import type { createAdminClient } from '@/lib/supabase/admin'

// Pure, DB-free logic for the Bot Request Inbox backstop notifier
// (follow-up to PR #137's own "optional Vercel Cron notify-only backstop"
// note - see docs/bot-api.md's "Backstop notifier" section). Kept
// separate from app/api/cron/bot-requests-backstop/route.ts's actual I/O
// so the detection/message-building rules - which thresholds trip, how
// the combined message reads - are unit-testable without a live
// database, same reasoning as lib/bot/rules.ts.
//
// This module itself never reads bot_requests, never writes anything,
// and never calls Resend/web-push/Supabase - the route is solely
// responsible for I/O and for respecting the hard safety rule that the
// cron may never touch bot_requests/bot_request_comments/bot_request_events
// or any of the claude_* functions.

export type BackstopSettings = {
  enabled: boolean
  approvedWaitMinutes: number
  pendingWaitMinutes: number
  renotifyHours: number
  emailEnabled: boolean
  email: string
}

export const DEFAULT_BACKSTOP_SETTINGS: BackstopSettings = {
  enabled: true,
  approvedWaitMinutes: 30,
  pendingWaitMinutes: 15,
  renotifyHours: 4,
  emailEnabled: true,
  email: 'jesse@savagechainsaws.com',
}

export type WaitingKind = 'approved_waiting' | 'pending_waiting'

export type BotRequestLike = {
  id: string
  from_bot: string
  title: string
  priority: string
  status: string
  jess_approved_at: string | null
  updated_at: string
  created_at: string
}

export type WaitingRequest = {
  id: string
  fromBot: string
  title: string
  priority: string
  kind: WaitingKind
  waitingSince: string
}

function minutesBetween(iso: string, now: Date): number {
  return (now.getTime() - new Date(iso).getTime()) / 60_000
}

// A request only becomes "approved and waiting" once it's been sitting
// in `approved` for at least waitMinutes, measured from jess_approved_at
// - falling back to updated_at only for the (should-be-impossible, per
// the bot_requests_enforce_status_integrity trigger) case where a row is
// somehow approved with no timestamp on it, rather than crashing on a
// null date.
export function isApprovedWaiting(row: Pick<BotRequestLike, 'status' | 'jess_approved_at' | 'updated_at'>, waitMinutes: number, now: Date): boolean {
  if (row.status !== 'approved') return false
  const since = row.jess_approved_at ?? row.updated_at
  return minutesBetween(since, now) >= waitMinutes
}

export function isPendingWaiting(row: Pick<BotRequestLike, 'status' | 'created_at'>, waitMinutes: number, now: Date): boolean {
  if (row.status !== 'pending_approval') return false
  return minutesBetween(row.created_at, now) >= waitMinutes
}

// Classifies every candidate row (already pre-filtered by the caller to
// status in ('approved', 'pending_approval') - every other status is
// ignored per the spec) into the waiting list the cron should consider
// notifying about. A row can only ever match one kind, since a row's
// status is exactly one of the two at read time.
export function classifyWaitingRequests(rows: BotRequestLike[], settings: BackstopSettings, now: Date): WaitingRequest[] {
  const waiting: WaitingRequest[] = []
  for (const row of rows) {
    if (isApprovedWaiting(row, settings.approvedWaitMinutes, now)) {
      waiting.push({ id: row.id, fromBot: row.from_bot, title: row.title, priority: row.priority, kind: 'approved_waiting', waitingSince: row.jess_approved_at ?? row.updated_at })
    } else if (isPendingWaiting(row, settings.pendingWaitMinutes, now)) {
      waiting.push({ id: row.id, fromBot: row.from_bot, title: row.title, priority: row.priority, kind: 'pending_waiting', waitingSince: row.created_at })
    }
  }
  return waiting
}

const MAX_TITLES_LISTED = 5

function botLabel(fromBot: string): string {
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

function pluralize(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

// Builds ONE combined notification for a run - never one per request, per
// the spec ("Notify Jesse with a single combined message per run, not one
// per request"). Only ever takes the requests the caller has already
// atomically claimed (claim_bot_request_notification returned true) -
// this function has no opinion on dedupe, it just renders whatever list
// it's given. Returns null when there's nothing to say, so the route
// sends nothing rather than an empty notification.
export function buildBackstopMessage(claimed: WaitingRequest[], now: Date): { title: string; body: string } | null {
  if (claimed.length === 0) return null

  const approved = claimed.filter(w => w.kind === 'approved_waiting')
  const pending = claimed.filter(w => w.kind === 'pending_waiting')

  const summaryParts: string[] = []
  if (approved.length > 0) {
    const oldestMinutes = Math.max(...approved.map(w => Math.round(minutesBetween(w.waitingSince, now))))
    summaryParts.push(`${pluralize(approved.length, 'approved request')} waiting for Claude (oldest ${oldestMinutes} min)`)
  }
  if (pending.length > 0) {
    summaryParts.push(`${pluralize(pending.length, 'request')} waiting for your approval`)
  }
  const title = summaryParts.join('. ') + '.'

  // Oldest-first, same priority convention as the inbox's own queue -
  // the names/titles listed are capped so a bad backlog doesn't produce
  // an unreadable wall of text; the summary line above still reflects
  // the true total either way.
  const sorted = [...claimed].sort((a, b) => minutesBetween(b.waitingSince, now) - minutesBetween(a.waitingSince, now))
  const listed = sorted.slice(0, MAX_TITLES_LISTED).map(w => `${botLabel(w.fromBot)}: ${w.title}`)
  const remaining = sorted.length - listed.length
  const body = remaining > 0 ? `${listed.join('\n')}\n+${remaining} more` : listed.join('\n')

  return { title, body }
}

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

const SHOP_SETTINGS_KEYS = {
  enabled: 'bot_backstop_enabled',
  approvedWaitMinutes: 'bot_backstop_approved_wait_minutes',
  pendingWaitMinutes: 'bot_backstop_pending_wait_minutes',
  renotifyHours: 'bot_backstop_renotify_hours',
  emailEnabled: 'bot_backstop_email_enabled',
  email: 'bot_backstop_email',
} as const

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback
  return value === 'true'
}

function parsePositiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return value !== undefined && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

// Same key/value shop_settings pattern as lib/billing.ts's
// getDefaultTaxRatePercent - every key is independently optional and
// falls back to DEFAULT_BACKSTOP_SETTINGS, so this feature works with
// zero configuration the moment the migration is applied; Jesse only
// needs to touch shop_settings if a default doesn't fit.
export async function loadBackstopSettings(admin: AdminClient): Promise<BackstopSettings> {
  const { data } = await admin.from('shop_settings').select('key, value').in('key', Object.values(SHOP_SETTINGS_KEYS))
  const byKey = new Map((data || []).map(row => [row.key as string, row.value as string]))

  return {
    enabled: parseBool(byKey.get(SHOP_SETTINGS_KEYS.enabled), DEFAULT_BACKSTOP_SETTINGS.enabled),
    approvedWaitMinutes: parsePositiveNumber(byKey.get(SHOP_SETTINGS_KEYS.approvedWaitMinutes), DEFAULT_BACKSTOP_SETTINGS.approvedWaitMinutes),
    pendingWaitMinutes: parsePositiveNumber(byKey.get(SHOP_SETTINGS_KEYS.pendingWaitMinutes), DEFAULT_BACKSTOP_SETTINGS.pendingWaitMinutes),
    renotifyHours: parsePositiveNumber(byKey.get(SHOP_SETTINGS_KEYS.renotifyHours), DEFAULT_BACKSTOP_SETTINGS.renotifyHours),
    emailEnabled: parseBool(byKey.get(SHOP_SETTINGS_KEYS.emailEnabled), DEFAULT_BACKSTOP_SETTINGS.emailEnabled),
    email: byKey.get(SHOP_SETTINGS_KEYS.email) || DEFAULT_BACKSTOP_SETTINGS.email,
  }
}
