import { NextRequest, NextResponse } from 'next/server'
import { withAnyBotAuth, jsonError } from '@/lib/bot/respond'
import { logBotAction } from '@/lib/bot/audit'

type RouteParams = { params: Promise<{ id: string }> }
const ENDPOINT = 'GET /api/bot/requests/:id'

const REQUEST_COLUMNS =
  'id, created_at, updated_at, from_bot, title, body, category, priority, touches, status, claude_response, pr_url, commit_sha, links'

// One of the calling bot's OWN requests, with its full thread. A request
// that exists but belongs to a different bot comes back as a plain 404,
// same as one that doesn't exist at all - never a 403, which would
// confirm to a bot that some OTHER bot's request with that id exists.
export async function GET(request: NextRequest, { params }: RouteParams) {
  const { id } = await params
  return withAnyBotAuth(request, ENDPOINT, async ({ admin, botName }) => {
    const { data: botRequest, error } = await admin
      .from('bot_requests')
      .select(REQUEST_COLUMNS)
      .eq('id', id)
      .eq('from_bot', botName)
      .maybeSingle()
    if (error) return jsonError(500, error.message)
    if (!botRequest) {
      await logBotAction(admin, { botName, action: 'request_read', endpoint: ENDPOINT, outcome: 'denied', detail: { reason: 'not_found_or_not_own', request_id: id } })
      return jsonError(404, 'Request not found.')
    }

    const { data: comments, error: commentsError } = await admin
      .from('bot_request_comments')
      .select('id, created_at, author_type, author_name, body')
      .eq('request_id', id)
      .order('created_at', { ascending: true })
    if (commentsError) return jsonError(500, commentsError.message)

    await logBotAction(admin, { botName, action: 'request_read', endpoint: ENDPOINT, targetTable: 'bot_requests', targetId: id, outcome: 'success' })
    return NextResponse.json({ request: botRequest, comments: comments || [] })
  })
}
