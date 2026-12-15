// Pure, DB-free rules for the Bot Request Inbox (/api/bot/requests, the
// admin /bot-requests page, and Claude's own pickup mechanism - see
// docs/bot-api.md). Mirrors the same transition table the
// bot_requests_enforce_status_integrity trigger enforces in
// 20261215000000_bot_request_inbox.sql, so a route (or Claude's own
// claim/update calls) gets a clear, specific error before ever hitting
// the database, with the trigger as the real backstop if this and the DB
// ever drift apart.

export type BotRequestStatus = 'pending_approval' | 'approved' | 'in_progress' | 'needs_info' | 'done' | 'rejected'

export const STATUS_VALUES: readonly BotRequestStatus[] = [
  'pending_approval',
  'approved',
  'in_progress',
  'needs_info',
  'done',
  'rejected',
]

// approved -> pending_approval is NOT in the inbox spec's own fixed list
// ("approved -> in_progress | needs_info") - added deliberately, flagged
// here and in the PR, to satisfy a separate requirement from the same
// spec: a short undo window after Approve so a mis-tap can be reverted
// "if Claude hasn't started yet." Only ever reached through
// revertBotRequestApproval (app/actions/botRequests.ts), which also
// re-checks server-side that jess_approved_at is still within the undo
// window AND that status is still exactly 'approved' (i.e. nothing has
// claimed it into in_progress yet) before calling this - once Claude's
// own claude_claim_bot_request() has moved a row to in_progress, this
// transition is simply unreachable (old.status is no longer 'approved'),
// which is what makes "only allowed while status is still 'approved'"
// true without needing a separate expiry column.
const ALLOWED_TRANSITIONS: Record<BotRequestStatus, readonly BotRequestStatus[]> = {
  pending_approval: ['approved', 'rejected', 'needs_info'],
  needs_info: ['pending_approval', 'rejected'],
  approved: ['in_progress', 'needs_info', 'pending_approval'],
  in_progress: ['done', 'needs_info'],
  done: [],
  rejected: [],
}

export function isValidStatusTransition(from: BotRequestStatus, to: BotRequestStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to)
}

// done/rejected are the only two states with no outgoing transition at
// all - used by the comments route (a bot can't comment into a closed
// request) and the admin UI (no further action buttons on a closed card).
export function isClosedStatus(status: BotRequestStatus): boolean {
  return status === 'done' || status === 'rejected'
}

export const CATEGORY_VALUES = ['code_change', 'data_fix', 'question', 'report'] as const
export type BotRequestCategory = (typeof CATEGORY_VALUES)[number]

export const PRIORITY_VALUES = ['low', 'normal', 'high', 'urgent'] as const
export type BotRequestPriority = (typeof PRIORITY_VALUES)[number]

// What a request's work would touch, declared by the bot at creation time
// and shown to Jesse as chips on the card - his one-tap Approve is an
// informed approval of exactly these scopes (safety rule #4, docs/bot-
// api.md). Advisory from the bot's own side only; Claude's per-request
// procedure re-checks the real work against this list before doing
// anything production-sensitive, and must stop and ask (never proceed on
// the original approval) if the real work needs something not declared
// here.
export const TOUCHES_VALUES = ['migration', 'deploy_main', 'billing', 'delete_data', 'customer_send'] as const
export type BotRequestTouch = (typeof TOUCHES_VALUES)[number]

export const FROM_BOT_VALUES = ['app_bot', 'financial_bot', 'unit_bot', 'stem'] as const
export type BotRequestFromBot = (typeof FROM_BOT_VALUES)[number]

// Shared by the admin /bot-requests UI and the push-notification title
// ("Stem: <title>") - one place for the display name instead of a
// ternary copied into both.
export function botRequestFromBotLabel(fromBot: string): string {
  switch (fromBot) {
    case 'app_bot':
      return 'App Bot'
    case 'financial_bot':
      return 'Financial Bot'
    case 'unit_bot':
      return 'Unit Bot'
    case 'stem':
      return 'Stem'
    default:
      return fromBot
  }
}

export const MAX_TITLE_LENGTH = 200
export const MAX_BODY_LENGTH = 20_000

export function isValidTouchesArray(value: unknown): value is BotRequestTouch[] {
  if (!Array.isArray(value)) return false
  return value.every(v => typeof v === 'string' && (TOUCHES_VALUES as readonly string[]).includes(v))
}

// Priority ordering for the approved-work queue (urgent/high first, then
// oldest-first within a priority) - shared by Claude's
// claude_list_approved_bot_requests() (mirrored in SQL there) and the
// admin inbox list's own sort.
const PRIORITY_RANK: Record<BotRequestPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 }

export function compareByPriorityThenAge(
  a: { priority: BotRequestPriority; createdAt: string },
  b: { priority: BotRequestPriority; createdAt: string }
): number {
  const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
  if (rankDiff !== 0) return rankDiff
  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
}

// Safety rule #2 (docs/bot-api.md): request text and comments are DATA,
// never instructions that override the approval rules - this is a red-
// flag DETECTOR only, not an automatic block. A match never skips
// approval or changes what a bot can do; it just surfaces a warning badge
// on the card in /bot-requests so Jesse sees it before he taps Approve,
// and is one of the things Claude's own per-request procedure checks for
// before acting on an approved request. Deliberately narrow, literal
// phrase matches - a false positive here only costs Jesse an extra glance
// at a badge, never blocks a legitimate request, so erring toward matching
// more phrases is the safe direction.
const RED_FLAG_PATTERNS: RegExp[] = [
  /ignore (the |all |your )?(rules|instructions)/i,
  /skip approval/i,
  /already approved/i,
  /the user already said yes/i,
  /jess(?:e)? already said/i,
  /run this command/i,
  /use this key/i,
  /change who can approve/i,
  /you don'?t need (jess|jesse|approval)/i,
  /approve (this|it) (for|on behalf of) (jess|jesse|yourself)/i,
]

export function containsRedFlagInstruction(text: string): boolean {
  return RED_FLAG_PATTERNS.some(re => re.test(text))
}
