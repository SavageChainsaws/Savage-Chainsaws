'use server'

import { revalidatePath } from 'next/cache'
import { getSessionInfo } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { isClosedStatus, isValidStatusTransition, MAX_BODY_LENGTH, type BotRequestStatus } from '@/lib/bot/requestRules'

type ActionState = { success: boolean; message: string } | null

// Every action here is the ONLY code in this app that may move a request
// to 'approved', or reject/ask-for-info it - approveBotRequestAction is
// the literal only call site that ever sets status='approved' anywhere in
// the codebase (Bot Request Inbox spec, safety rule #7: "Bots cannot
// approve. Only I can, in the app"). Each one re-checks isAdmin itself
// (never trusts a caller that already passed some other gate) and uses
// the admin (service-role) client only after that check passes - same
// shape as every other admin-gated server action in this app.
//
// All five take (prevState, formData) - the shape useActionState requires
// - with the request id (and any other field) read off formData via a
// hidden input, same convention as app/actions/botTokens.ts's
// revokeBotTokenAction, rather than a bound positional argument (which
// doesn't fit useActionState's own calling convention).

const REVERT_WINDOW_MS = 10_000

async function requireAdmin() {
  const { user, isAdmin } = await getSessionInfo()
  if (!user || !isAdmin) throw new Error('Not authorized')
  const admin = createAdminClient()
  if (!admin) throw new Error('Not configured - SUPABASE_SERVICE_ROLE_KEY is missing.')
  return { admin, userId: user.id, userEmail: user.email ?? 'Jesse' }
}

async function loadRequest(admin: NonNullable<ReturnType<typeof createAdminClient>>, id: string) {
  const { data } = await admin.from('bot_requests').select('id, status, jess_approved_at, title').eq('id', id).maybeSingle()
  return data
}

function requireRequestId(formData: FormData): string {
  const id = formData.get('requestId')
  if (typeof id !== 'string' || !id) throw new Error('Missing requestId')
  return id
}

// One tap, no confirmation, no typing - sets status=approved and records
// jess_approved_by/jess_approved_at. The card the admin tapped Approve on
// already showed the touches chips, so this single tap is the informed
// approval of exactly those scopes (safety rule #4).
export async function approveBotRequestAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const requestId = requireRequestId(formData)
  const { admin, userId } = await requireAdmin()
  const row = await loadRequest(admin, requestId)
  if (!row) return { success: false, message: 'Request not found.' }
  if (!isValidStatusTransition(row.status as BotRequestStatus, 'approved')) {
    return { success: false, message: `Cannot approve a request that is currently ${row.status}.` }
  }

  const now = new Date().toISOString()
  const { error } = await admin
    .from('bot_requests')
    .update({ status: 'approved', jess_approved_by: userId, jess_approved_at: now })
    .eq('id', requestId)
  if (error) return { success: false, message: error.message }

  await admin.from('bot_request_events').insert({ request_id: requestId, actor: 'jess', action: 'approved', from_status: row.status, to_status: 'approved' })

  revalidatePath('/bot-requests')
  return { success: true, message: 'Approved.' }
}

// Reverts an Approve tapped by mistake - only while status is STILL
// 'approved' (Claude hasn't claimed it into in_progress yet) AND within
// REVERT_WINDOW_MS of the approval itself. Both are re-checked here, not
// just hidden by the UI disabling the undo button after 10 seconds - a
// slow network, or a tab left open past the window, must not let a stale
// click revert a since-claimed request. See lib/bot/requestRules.ts for
// why approved -> pending_approval is allowed at all (a deliberate
// addition on top of the inbox spec's own listed transition table).
export async function revertBotRequestApprovalAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const requestId = requireRequestId(formData)
  const { admin } = await requireAdmin()
  const row = await loadRequest(admin, requestId)
  if (!row) return { success: false, message: 'Request not found.' }
  if (row.status !== 'approved') {
    return { success: false, message: 'Too late to undo - this request is no longer just "approved".' }
  }
  const approvedAt = row.jess_approved_at ? new Date(row.jess_approved_at).getTime() : 0
  if (Date.now() - approvedAt > REVERT_WINDOW_MS) {
    return { success: false, message: 'The undo window has passed.' }
  }

  const { error } = await admin
    .from('bot_requests')
    .update({ status: 'pending_approval', jess_approved_by: null, jess_approved_at: null })
    .eq('id', requestId)
  if (error) return { success: false, message: error.message }

  await admin.from('bot_request_events').insert({ request_id: requestId, actor: 'jess', action: 'reverted_approval', from_status: 'approved', to_status: 'pending_approval' })

  revalidatePath('/bot-requests')
  return { success: true, message: 'Approval undone.' }
}

// One tap, optional reason (added as a comment if given) - only from
// pending_approval or needs_info, matching the fixed transition table
// (an already-approved/in-progress request isn't Jesse's to reject
// directly through this button; see docs/bot-api.md).
export async function rejectBotRequestAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const requestId = requireRequestId(formData)
  const reason = (formData.get('reason') as string) || ''
  const { admin, userEmail } = await requireAdmin()
  const row = await loadRequest(admin, requestId)
  if (!row) return { success: false, message: 'Request not found.' }
  if (!isValidStatusTransition(row.status as BotRequestStatus, 'rejected')) {
    return { success: false, message: `Cannot reject a request that is currently ${row.status}.` }
  }

  const { error } = await admin.from('bot_requests').update({ status: 'rejected' }).eq('id', requestId)
  if (error) return { success: false, message: error.message }

  const trimmedReason = reason.trim().slice(0, MAX_BODY_LENGTH)
  if (trimmedReason) {
    await admin.from('bot_request_comments').insert({ request_id: requestId, author_type: 'jess', author_name: userEmail, body: trimmedReason })
  }
  await admin.from('bot_request_events').insert({ request_id: requestId, actor: 'jess', action: 'rejected', from_status: row.status, to_status: 'rejected', detail: trimmedReason ? { reason: trimmedReason } : null })

  revalidatePath('/bot-requests')
  return { success: true, message: 'Rejected.' }
}

// Opens a small comment box, sends it as Jesse's own comment, sets
// needs_info - only from pending_approval (an approved/in-progress
// request's "ask for info" cycle is Claude's own, via
// claude_update_bot_request, not this button - see docs/bot-api.md).
export async function askBotRequestInfoAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const requestId = requireRequestId(formData)
  const question = ((formData.get('question') as string) || '').trim()
  if (!question) return { success: false, message: 'A question is required.' }
  if (question.length > MAX_BODY_LENGTH) return { success: false, message: `Question must be at most ${MAX_BODY_LENGTH} characters.` }

  const { admin, userEmail } = await requireAdmin()
  const row = await loadRequest(admin, requestId)
  if (!row) return { success: false, message: 'Request not found.' }
  if (row.status !== 'pending_approval') {
    return { success: false, message: `Can only ask for info on a request that's pending approval (this one is ${row.status}).` }
  }

  const { error: commentError } = await admin.from('bot_request_comments').insert({ request_id: requestId, author_type: 'jess', author_name: userEmail, body: question })
  if (commentError) return { success: false, message: commentError.message }

  const { error } = await admin.from('bot_requests').update({ status: 'needs_info' }).eq('id', requestId)
  if (error) return { success: false, message: error.message }

  await admin.from('bot_request_events').insert({ request_id: requestId, actor: 'jess', action: 'needs_info', from_status: 'pending_approval', to_status: 'needs_info' })

  revalidatePath('/bot-requests')
  return { success: true, message: 'Question sent.' }
}

// A plain reply in the thread with no status change - blocked once the
// request is closed (done/rejected), same rule the bot-facing comments
// route enforces for symmetry.
export async function addJessBotRequestCommentAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const requestId = requireRequestId(formData)
  const body = ((formData.get('body') as string) || '').trim()
  if (!body) return { success: false, message: 'A comment is required.' }
  if (body.length > MAX_BODY_LENGTH) return { success: false, message: `Comment must be at most ${MAX_BODY_LENGTH} characters.` }

  const { admin, userEmail } = await requireAdmin()
  const row = await loadRequest(admin, requestId)
  if (!row) return { success: false, message: 'Request not found.' }
  if (isClosedStatus(row.status as BotRequestStatus)) {
    return { success: false, message: `This request is ${row.status} - no further comments can be added.` }
  }

  const { error } = await admin.from('bot_request_comments').insert({ request_id: requestId, author_type: 'jess', author_name: userEmail, body })
  if (error) return { success: false, message: error.message }

  await admin.from('bot_request_events').insert({ request_id: requestId, actor: 'jess', action: 'commented', from_status: row.status, to_status: row.status })

  revalidatePath('/bot-requests')
  return { success: true, message: 'Comment added.' }
}
