import { NextRequest, NextResponse } from 'next/server'
import { withAnyBotAuth, jsonError } from '@/lib/bot/respond'
import { withIdempotency, requireIdempotencyKey } from '@/lib/bot/idempotency'
import { logBotAction } from '@/lib/bot/audit'
import { findSecretInAny, SECRET_DETECTED_MESSAGE } from '@/lib/bot/secretFilter'
import { sendPushToAdmins } from '@/lib/push'
import {
  isClosedStatus,
  isValidStatusTransition,
  containsRedFlagInstruction,
  botRequestFromBotLabel,
  MAX_BODY_LENGTH,
  type BotRequestStatus,
} from '@/lib/bot/requestRules'

type RouteParams = { params: Promise<{ id: string }> }
const ENDPOINT = 'POST /api/bot/requests/:id/comments'

// Adds a comment to the calling bot's own request. If the request is
// 'needs_info', a bot's reply here moves it back to 'pending_approval' so
// Jesse sees it again (same shape as the admin's own "Ask for info" ->
// bot answers -> back in the inbox loop) - any other status is left
// unchanged by a comment alone. Refused with 409 once the request is
// 'done' or 'rejected' - there is nothing further to discuss on a closed
// request.
export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params
  return withAnyBotAuth(request, ENDPOINT, async ({ admin, botName }) => {
    const idempotencyKey = requireIdempotencyKey(request)
    if (!idempotencyKey) return jsonError(400, 'Missing required Idempotency-Key header.')

    const result = await withIdempotency(admin, { botName, endpoint: ENDPOINT, idempotencyKey }, async () => {
      const { data: botRequest, error: loadError } = await admin
        .from('bot_requests')
        .select('id, status, title')
        .eq('id', id)
        .eq('from_bot', botName)
        .maybeSingle()
      if (loadError) return { status: 500, body: { error: loadError.message } }
      if (!botRequest) {
        await logBotAction(admin, { botName, action: 'request_comment', endpoint: ENDPOINT, outcome: 'denied', detail: { reason: 'not_found_or_not_own', request_id: id } })
        return { status: 404, body: { error: 'Request not found.' } }
      }

      const currentStatus = botRequest.status as BotRequestStatus
      if (isClosedStatus(currentStatus)) {
        await logBotAction(admin, { botName, action: 'request_comment', endpoint: ENDPOINT, targetTable: 'bot_requests', targetId: id, outcome: 'denied', detail: { reason: 'request_closed', status: currentStatus } })
        return { status: 409, body: { error: `This request is ${currentStatus} - no further comments can be added.` } }
      }

      const body = await request.json().catch(() => null)
      const commentBody = typeof body?.body === 'string' ? body.body.trim() : ''
      if (!commentBody || commentBody.length > MAX_BODY_LENGTH) {
        return { status: 400, body: { error: `body is required and must be at most ${MAX_BODY_LENGTH} characters.` } }
      }

      const secretHit = findSecretInAny(commentBody)
      if (secretHit.found) {
        await logBotAction(admin, { botName, action: 'request_comment', endpoint: ENDPOINT, targetTable: 'bot_requests', targetId: id, outcome: 'denied', detail: { reason: 'possible_secret_detected', kind: secretHit.kind } })
        return { status: 400, body: { error: SECRET_DETECTED_MESSAGE } }
      }

      const { data: comment, error: commentError } = await admin
        .from('bot_request_comments')
        .insert({ request_id: id, author_type: 'bot', author_name: botName, body: commentBody })
        .select('id, created_at, author_type, author_name, body')
        .single()
      if (commentError) {
        await logBotAction(admin, { botName, action: 'request_comment', endpoint: ENDPOINT, targetTable: 'bot_requests', targetId: id, outcome: 'error', detail: { message: commentError.message } })
        return { status: 500, body: { error: commentError.message } }
      }

      let newStatus: BotRequestStatus = currentStatus
      if (currentStatus === 'needs_info' && isValidStatusTransition('needs_info', 'pending_approval')) {
        const { error: statusError } = await admin.from('bot_requests').update({ status: 'pending_approval' }).eq('id', id)
        if (!statusError) {
          newStatus = 'pending_approval'
          await admin.from('bot_request_events').insert({
            request_id: id,
            actor: `bot:${botName}`,
            action: 'bot_replied',
            from_status: 'needs_info',
            to_status: 'pending_approval',
          })
        }
      }

      const redFlagged = containsRedFlagInstruction(commentBody)
      await logBotAction(admin, {
        botName,
        action: 'request_comment',
        endpoint: ENDPOINT,
        targetTable: 'bot_requests',
        targetId: id,
        outcome: 'success',
        detail: { comment_id: comment.id, new_status: newStatus, red_flag: redFlagged },
      })

      void sendPushToAdmins({
        title: `${botRequestFromBotLabel(botName)} replied: ${botRequest.title}`,
        body: 'New comment on a bot request',
        url: `/bot-requests?open=${id}`,
        tag: `bot-request-${id}`,
      })

      return { status: 201, body: { comment, status: newStatus, red_flag: redFlagged } }
    })

    return NextResponse.json(result.body, { status: result.status, headers: result.replayed ? { 'Idempotent-Replay': 'true' } : undefined })
  })
}
