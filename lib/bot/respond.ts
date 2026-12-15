import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { verifyBotToken, verifyAnyBotToken, type BotName } from './auth'
import { logBotAction, ANONYMOUS_BOT_LABEL } from './audit'
import { checkRateLimit, RATE_LIMIT_WINDOW_SECONDS } from './rateLimit'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

// Every /api/bot/* route wraps its handler in this: verifies the bearer
// token names the SPECIFIC bot the route is for (an App Bot token can
// never reach a Financial Bot route or vice versa), audits a denial, and
// turns an unhandled throw into a logged 500 instead of leaking a stack
// trace. The handler receives the already-verified bot identity and an
// admin (service-role) client - RLS can't gate a bot with no auth.uid(),
// so every permission decision inside the handler is enforced in code,
// never assumed from RLS.
export async function withBotAuth(
  request: Request,
  requiredBot: BotName,
  endpoint: string,
  handler: (ctx: { admin: AdminClient; botName: BotName }) => Promise<Response>
): Promise<Response> {
  const admin = createAdminClient()
  if (!admin) {
    return NextResponse.json({ error: 'Not configured - SUPABASE_SERVICE_ROLE_KEY is missing.' }, { status: 500 })
  }

  const identity = await verifyBotToken(request, requiredBot)
  if (!identity) {
    // Logged under ANONYMOUS_BOT_LABEL, never requiredBot - the caller has
    // no verified identity at this point (missing/unknown/revoked/wrong-
    // scope token), so attributing the row to the real bot_name would mean
    // every one of these counts toward THAT bot's own rate limit (see
    // checkRateLimit below, which counts all bot_audit_log rows for a
    // bot_name regardless of outcome). That previously let anyone lock out
    // the real App Bot/Financial Bot/Unit Bot token just by sending 120+
    // bad-token requests - a flood of invalid auth attempts must never be
    // able to rate-limit the bot those attempts were impersonating.
    await logBotAction(admin, {
      botName: ANONYMOUS_BOT_LABEL,
      action: 'auth',
      endpoint,
      outcome: 'denied',
      detail: { reason: 'invalid_missing_or_wrong_bot_token', attempted_bot_name: requiredBot },
    })
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 })
  }

  // Applies to every bot, every call - a simple per-bot-scope fixed-
  // lookback count against bot_audit_log (see lib/bot/rateLimit.ts), to
  // catch a runaway or misbehaving bot before it can do real damage. This
  // check itself is also audited (outcome: 'denied'), same as every other
  // rejection here - correctly counted against identity.botName, since
  // this IS a real, successfully-authenticated bot (unlike the anonymous
  // case above).
  if (await checkRateLimit(admin, identity.botName)) {
    await logBotAction(admin, {
      botName: identity.botName,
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
    return await handler({ admin, botName: identity.botName })
  } catch (err) {
    await logBotAction(admin, {
      botName: identity.botName,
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

// Same shape as withBotAuth above, for a route any of the four bots may
// call - the Bot Request Inbox's /api/bot/requests/* (see
// docs/bot-api.md). There is no single bot this route is scoped to, so
// the handler receives whichever real, verified bot_name the token
// belongs to, rather than asserting one in advance. Rate-limited and
// audited against that SAME real bot_name - the inbox deliberately shares
// its bucket with that bot's other /api/bot/app|financial|unit/* calls
// (unlike the separate invoice API's namespaced 'invoice_api:' labels),
// since this uses the exact same per-bot token identity those routes
// already do, not a second auth scheme.
export async function withAnyBotAuth(
  request: Request,
  endpoint: string,
  handler: (ctx: { admin: AdminClient; botName: BotName }) => Promise<Response>
): Promise<Response> {
  const admin = createAdminClient()
  if (!admin) {
    return NextResponse.json({ error: 'Not configured - SUPABASE_SERVICE_ROLE_KEY is missing.' }, { status: 500 })
  }

  const identity = await verifyAnyBotToken(request)
  if (!identity) {
    await logBotAction(admin, {
      botName: ANONYMOUS_BOT_LABEL,
      action: 'auth',
      endpoint,
      outcome: 'denied',
      detail: { reason: 'invalid_missing_or_revoked_bot_token' },
    })
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 })
  }

  if (await checkRateLimit(admin, identity.botName)) {
    await logBotAction(admin, {
      botName: identity.botName,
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
    return await handler({ admin, botName: identity.botName })
  } catch (err) {
    await logBotAction(admin, {
      botName: identity.botName,
      action: 'unhandled_error',
      endpoint,
      outcome: 'error',
      detail: { message: err instanceof Error ? err.message : String(err) },
    })
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
