import { NextRequest, NextResponse } from 'next/server'
import { withAnyBotAuth, jsonError } from '@/lib/bot/respond'
import { withIdempotency, requireIdempotencyKey } from '@/lib/bot/idempotency'
import { logBotAction } from '@/lib/bot/audit'
import { checkCreateRateLimit, CREATE_RATE_LIMIT_WINDOW_HOURS, CREATE_RATE_LIMIT_MAX_PER_WINDOW } from '@/lib/bot/rateLimit'
import { findSecretInAny, SECRET_DETECTED_MESSAGE } from '@/lib/bot/secretFilter'
import { sendPushToAdmins } from '@/lib/push'
import {
  CATEGORY_VALUES,
  PRIORITY_VALUES,
  STATUS_VALUES,
  isValidTouchesArray,
  containsRedFlagInstruction,
  botRequestFromBotLabel,
  MAX_TITLE_LENGTH,
  MAX_BODY_LENGTH,
  type BotRequestStatus,
} from '@/lib/bot/requestRules'

const ENDPOINT_GET = 'GET /api/bot/requests'
const ENDPOINT_POST = 'POST /api/bot/requests'

const REQUEST_LIST_COLUMNS =
  'id, created_at, updated_at, from_bot, title, body, category, priority, touches, status, claude_response, pr_url, commit_sha, links'

// A bot may only ever list/read its OWN requests - never another bot's,
// and never jess_approved_by/jess_approved_at (internal bookkeeping for
// the admin UI, not something a bot has any use for or should be able to
// infer who approved from). Optional ?status= narrows further.
export async function GET(request: NextRequest) {
  return withAnyBotAuth(request, ENDPOINT_GET, async ({ admin, botName }) => {
    const { searchParams } = request.nextUrl
    const statusFilter = searchParams.get('status')
    if (statusFilter && !(STATUS_VALUES as readonly string[]).includes(statusFilter)) {
      return jsonError(400, `Invalid status filter - must be one of: ${STATUS_VALUES.join(', ')}`)
    }

    let query = admin
      .from('bot_requests')
      .select(REQUEST_LIST_COLUMNS)
      .eq('from_bot', botName)
      .order('created_at', { ascending: false })
      .limit(200)
    if (statusFilter) query = query.eq('status', statusFilter as BotRequestStatus)

    const { data, error } = await query
    if (error) return jsonError(500, error.message)

    await logBotAction(admin, { botName, action: 'requests_read', endpoint: ENDPOINT_GET, outcome: 'success', detail: { count: data?.length ?? 0 } })
    return NextResponse.json({ requests: data || [] })
  })
}

const ALLOWED_CREATE_FIELDS = new Set(['title', 'body', 'category', 'priority', 'touches'])

// Creates a request, always landing as status: 'pending_approval' - the
// bot cannot set status, approval fields, claude_response, pr_url, or
// commit_sha (not just "the route ignores them if sent" - an unknown or
// forbidden field in the body is rejected with 400 outright, per the
// spec's explicit ask, and the bot_requests_enforce_status_integrity
// trigger forces status/approval fields on every INSERT regardless, as a
// second, independent backstop).
export async function POST(request: NextRequest) {
  return withAnyBotAuth(request, ENDPOINT_POST, async ({ admin, botName }) => {
    const idempotencyKey = requireIdempotencyKey(request)
    if (!idempotencyKey) return jsonError(400, 'Missing required Idempotency-Key header.')

    if (await checkCreateRateLimit(admin, botName)) {
      await logBotAction(admin, {
        botName,
        action: 'rate_limit',
        endpoint: ENDPOINT_POST,
        outcome: 'denied',
        detail: { reason: 'create_rate_limited', limit: CREATE_RATE_LIMIT_MAX_PER_WINDOW, window_hours: CREATE_RATE_LIMIT_WINDOW_HOURS },
      })
      return NextResponse.json(
        { error: `Rate limited - at most ${CREATE_RATE_LIMIT_MAX_PER_WINDOW} new requests per ${CREATE_RATE_LIMIT_WINDOW_HOURS}h per bot.` },
        { status: 429, headers: { 'Retry-After': String(CREATE_RATE_LIMIT_WINDOW_HOURS * 3600) } }
      )
    }

    const result = await withIdempotency(admin, { botName, endpoint: ENDPOINT_POST, idempotencyKey }, async () => {
      const body = await request.json().catch(() => null)
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { status: 400, body: { error: 'Invalid JSON body.' } }
      }

      const badKey = Object.keys(body).find(key => !ALLOWED_CREATE_FIELDS.has(key))
      if (badKey) {
        await logBotAction(admin, { botName, action: 'request_create', endpoint: ENDPOINT_POST, outcome: 'denied', detail: { reason: `unknown_or_forbidden_field_${badKey}` } })
        return { status: 400, body: { error: `Unknown or forbidden field: ${badKey}` } }
      }

      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const bodyText = typeof body.body === 'string' ? body.body.trim() : ''
      const category = body.category
      const priority = body.priority ?? 'normal'
      const touches = body.touches ?? []

      if (!title || title.length > MAX_TITLE_LENGTH) {
        return { status: 400, body: { error: `title is required and must be at most ${MAX_TITLE_LENGTH} characters.` } }
      }
      if (!bodyText || bodyText.length > MAX_BODY_LENGTH) {
        return { status: 400, body: { error: `body is required and must be at most ${MAX_BODY_LENGTH} characters.` } }
      }
      if (!(CATEGORY_VALUES as readonly string[]).includes(category)) {
        return { status: 400, body: { error: `category must be one of: ${CATEGORY_VALUES.join(', ')}` } }
      }
      if (!(PRIORITY_VALUES as readonly string[]).includes(priority)) {
        return { status: 400, body: { error: `priority must be one of: ${PRIORITY_VALUES.join(', ')}` } }
      }
      if (!isValidTouchesArray(touches)) {
        return { status: 400, body: { error: 'touches must be an array drawn from: migration, deploy_main, billing, delete_data, customer_send' } }
      }

      const secretHit = findSecretInAny(title, bodyText)
      if (secretHit.found) {
        await logBotAction(admin, { botName, action: 'request_create', endpoint: ENDPOINT_POST, outcome: 'denied', detail: { reason: 'possible_secret_detected', kind: secretHit.kind } })
        return { status: 400, body: { error: SECRET_DETECTED_MESSAGE } }
      }

      const redFlagged = containsRedFlagInstruction(title) || containsRedFlagInstruction(bodyText)

      const { data: created, error } = await admin
        .from('bot_requests')
        .insert({ from_bot: botName, title, body: bodyText, category, priority, touches })
        .select(REQUEST_LIST_COLUMNS)
        .single()
      if (error) {
        await logBotAction(admin, { botName, action: 'request_create', endpoint: ENDPOINT_POST, outcome: 'error', detail: { message: error.message } })
        return { status: 500, body: { error: error.message } }
      }

      await admin.from('bot_request_events').insert({
        request_id: created.id,
        actor: `bot:${botName}`,
        action: 'created',
        from_status: null,
        to_status: 'pending_approval',
        detail: redFlagged ? { red_flag: true } : null,
      })

      await logBotAction(admin, {
        botName,
        action: 'request_create',
        endpoint: ENDPOINT_POST,
        targetTable: 'bot_requests',
        targetId: created.id as string,
        outcome: 'success',
        detail: { category, priority, touches, red_flag: redFlagged },
      })

      // Push body is bot name + category/priority ONLY - never the
      // request's own title/body text (spec: "The push body must not
      // contain the request body text, only the bot name and title" -
      // title is the notification's title line, not the push `body`
      // field, so it's kept out of the push body here too, on the safe
      // side of that instruction).
      void sendPushToAdmins({
        title: `${botRequestFromBotLabel(botName)}: ${title}`,
        body: `${category} · ${priority} priority`,
        url: `/bot-requests?open=${created.id}`,
        tag: `bot-request-${created.id}`,
      })

      return { status: 201, body: { request: created, red_flag: redFlagged } }
    })

    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { 'Idempotent-Replay': 'true' } : undefined })
  })
}
