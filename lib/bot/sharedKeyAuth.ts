import { timingSafeEqual, createHash } from 'crypto'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logBotAction, ANONYMOUS_BOT_LABEL } from './audit'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

// Auth for the invoice-management API (/api/bot/customers, /api/bot/invoices/*
// - see docs/bot-api.md). Deliberately NOT the per-bot bot_tokens system the
// original /api/bot/app|financial|unit/* routes use (lib/bot/auth.ts) - App
// Bot and Stem both need the exact same invoice capabilities here, with no
// per-row ownership split between them the way App Bot vs Unit Bot had, so
// one shared secret (the BOT_API_KEY env var) is simpler and there's nothing
// for a second bot-specific token to actually gate. Which bot is calling is
// self-reported via X-Bot-Caller, purely for bot_audit_log attribution -
// it is NOT a security boundary (either caller can claim to be either bot).
export type InvoiceBotCaller = 'app_bot' | 'stem'
const VALID_CALLERS: readonly InvoiceBotCaller[] = ['app_bot', 'stem']

const RATE_LIMIT_WINDOW_SECONDS = 60
const RATE_LIMIT_MAX_PER_WINDOW = 120

function sha256(input: string): Buffer {
  return createHash('sha256').update(input).digest()
}

// Hashing both sides to a fixed-length digest before comparing, rather than
// calling timingSafeEqual on the raw strings, sidesteps its own footgun: it
// throws (not returns false) when the two buffers differ in length, and
// checking lengths first would itself leak timing information about how
// long the real key is. sha256 output is always 32 bytes either way.
//
// process.env.BOT_API_KEY is trimmed before hashing - Vercel's env var UI
// (and a pasted value generally) can carry a trailing newline/space that's
// invisible when copy-pasted but would make every real request fail this
// comparison with no clue why. The provided header value is trimmed too
// (same as every other bearer-token check in this app), so neither side's
// incidental whitespace matters.
function verifyBotApiKey(request: Request): boolean {
  const auth = request.headers.get('authorization') || ''
  const match = auth.match(/^Bearer\s+(.+)$/i)
  if (!match) return false
  const provided = match[1].trim()
  const expected = (process.env.BOT_API_KEY || '').trim()
  if (!expected || !provided) return false
  return timingSafeEqual(sha256(provided), sha256(expected))
}

function readCaller(request: Request): InvoiceBotCaller | null {
  const raw = (request.headers.get('x-bot-caller') || '').trim().toLowerCase()
  return (VALID_CALLERS as readonly string[]).includes(raw) ? (raw as InvoiceBotCaller) : null
}

// bot_audit_log.bot_name for every row this auth scheme writes is prefixed
// 'invoice_api:' - NOT the plain 'app_bot'/'stem' the caller reported. The
// older bot_tokens system (lib/bot/auth.ts) already writes bot_name='app_bot'
// rows for its own, completely separate routes; without this prefix, the
// two systems' rate limits would silently share one counter (checkRateLimit-
// style queries there count ALL bot_audit_log rows for a bot_name regardless
// of which auth scheme wrote them), so a busy day on the old /api/bot/app/*
// routes could lock this API out, or vice versa, for reasons neither side
// could see. Every route handler must use this (not the bare caller) in its
// own logBotAction calls too - see docs/bot-api.md.
export function auditLabel(caller: InvoiceBotCaller): string {
  return `invoice_api:${caller}`
}

// Same fixed-lookback-count approach as lib/bot/rateLimit.ts's checkRateLimit,
// just keyed on the namespaced caller label instead of a bot_tokens-backed
// BotName, since that's all identity this auth scheme has. Deliberately a
// separate function (not a BotName cast into the existing one) - this bot
// can never be locked out of counting itself by logging a denial under the
// shared ANONYMOUS_BOT_LABEL the way withBotAuth does, because there's no
// separate "real bot identity" to protect here: an invalid key is rejected
// before a caller is even read, so nothing gets logged under a caller name
// until the key itself has already checked out.
async function checkCallerRateLimit(admin: AdminClient, caller: InvoiceBotCaller): Promise<boolean> {
  const since = new Date(Date.now() - RATE_LIMIT_WINDOW_SECONDS * 1000).toISOString()
  const { count } = await admin
    .from('bot_audit_log')
    .select('id', { count: 'exact', head: true })
    .eq('bot_name', auditLabel(caller))
    .neq('action', 'rate_limit')
    .gte('created_at', since)
  return (count ?? 0) >= RATE_LIMIT_MAX_PER_WINDOW
}

// Every /api/bot/customers and /api/bot/invoices/* route wraps its handler
// in this - verifies the shared BOT_API_KEY, reads+validates the caller
// label, enforces the same per-caller rate limit every other bot gets, and
// turns an unhandled throw into a logged 500 instead of leaking a stack
// trace. See lib/bot/auth.ts's withBotAuth for the parallel older system.
export async function withInvoiceBotAuth(
  request: Request,
  endpoint: string,
  handler: (ctx: { admin: AdminClient; caller: InvoiceBotCaller }) => Promise<Response>
): Promise<Response> {
  const admin = createAdminClient()
  if (!admin) {
    return NextResponse.json({ error: 'Not configured - SUPABASE_SERVICE_ROLE_KEY is missing.' }, { status: 500 })
  }

  if (!verifyBotApiKey(request)) {
    await logBotAction(admin, {
      botName: ANONYMOUS_BOT_LABEL,
      action: 'auth',
      endpoint,
      outcome: 'denied',
      detail: { reason: 'invalid_or_missing_bot_api_key' },
    })
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 })
  }

  const caller = readCaller(request)
  if (!caller) {
    return NextResponse.json(
      { error: `Missing or invalid X-Bot-Caller header - must be one of: ${VALID_CALLERS.join(', ')}` },
      { status: 400 }
    )
  }

  if (await checkCallerRateLimit(admin, caller)) {
    await logBotAction(admin, {
      botName: auditLabel(caller),
      action: 'rate_limit',
      endpoint,
      outcome: 'denied',
      detail: { reason: 'rate_limited' },
    })
    return NextResponse.json(
      { error: 'Rate limited - slow down and retry shortly.' },
      { status: 429, headers: { 'Retry-After': String(RATE_LIMIT_WINDOW_SECONDS) } }
    )
  }

  try {
    return await handler({ admin, caller })
  } catch (err) {
    await logBotAction(admin, {
      botName: auditLabel(caller),
      action: 'unhandled_error',
      endpoint,
      outcome: 'error',
      detail: { message: err instanceof Error ? err.message : String(err) },
    })
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}

export function jsonError(status: number, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error, ...extra }, { status })
}

// A denied/rejected bot write (400 bad input, 404 not found, 409 business-
// rule conflict) is still audited, same as a 401/429 - the older bot_tokens
// system already does this for every outcome ("allowed, denied, and errored
// attempts alike" per docs/HANDOFF.md); a bot repeatedly hitting the same
// wall should be visible in bot_audit_log, not just in whatever logs the
// bot itself keeps.
export async function deniedError(
  admin: AdminClient,
  caller: InvoiceBotCaller,
  params: {
    action: string
    endpoint: string
    status: number
    error: string
    reason: string
    targetTable?: string | null
    targetId?: string | null
    detail?: Record<string, unknown>
  }
): Promise<NextResponse> {
  await logBotAction(admin, {
    botName: auditLabel(caller),
    action: params.action,
    endpoint: params.endpoint,
    targetTable: params.targetTable ?? null,
    targetId: params.targetId ?? null,
    outcome: 'denied',
    detail: { reason: params.reason, ...params.detail },
  })
  return NextResponse.json({ error: params.error }, { status: params.status })
}
