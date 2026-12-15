import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual, createHash } from 'crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendPushToAdmins } from '@/lib/push'
import { sendEmail } from '@/lib/email'
import { escapeHtml } from '@/lib/text'
import { loadBackstopSettings, classifyWaitingRequests, buildBackstopMessage, type BotRequestLike } from '@/lib/bot/backstopNotifier'

// Notify-only backstop for the Bot Request Inbox (PR #137's own flagged
// follow-up - see docs/bot-api.md "Backstop notifier"). Hard rule, also
// covered by this route's own tests: this route NEVER writes to
// bot_requests/bot_request_comments/bot_request_events, NEVER calls any
// of the claude_* functions, NEVER calls a bot API route or an LLM, and
// NEVER sends anything to a customer - its only write, anywhere, is the
// dedupe claim in bot_request_notifications (via
// claim_bot_request_notification(), which is itself SELECT-before-WRITE
// scoped to that one table). It detects and notifies Jesse; it does not
// act.
//
// Triggered by Vercel Cron (see vercel.json) - Vercel sends CRON_SECRET
// as a Bearer token automatically when that env var is set. A missing or
// wrong secret is a flat 401 and the route does nothing else; if
// CRON_SECRET itself is unset, this fails closed (401), never open.

function verifyCronSecret(request: Request): boolean {
  const expected = (process.env.CRON_SECRET || '').trim()
  if (!expected) return false
  const match = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)
  const provided = match ? match[1].trim() : ''
  if (!provided) return false
  // Hashing both sides to a fixed-length digest before comparing, same
  // reasoning as lib/bot/sharedKeyAuth.ts's verifyBotApiKey -
  // timingSafeEqual throws on a length mismatch rather than returning
  // false, and checking lengths first would itself leak timing
  // information about the real secret's length.
  const hash = (s: string) => createHash('sha256').update(s).digest()
  return timingSafeEqual(hash(provided), hash(expected))
}

const CANDIDATE_COLUMNS = 'id, from_bot, title, priority, status, jess_approved_at, updated_at, created_at'

export async function GET(request: NextRequest) {
  if (!verifyCronSecret(request)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 401 })
  }

  const admin = createAdminClient()
  if (!admin) {
    return NextResponse.json({ error: 'Not configured - SUPABASE_SERVICE_ROLE_KEY is missing.' }, { status: 500 })
  }

  const settings = await loadBackstopSettings(admin)
  if (!settings.enabled) {
    return NextResponse.json({ ok: true, skipped: 'bot_backstop_enabled is false' })
  }

  const now = new Date()
  // Every other status (in_progress/needs_info/done/rejected) is ignored
  // outright, per the spec - this filter is the only thing read from
  // bot_requests, and it's a plain SELECT.
  const { data: candidates, error } = await admin.from('bot_requests').select(CANDIDATE_COLUMNS).in('status', ['approved', 'pending_approval'])
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const waiting = classifyWaitingRequests((candidates || []) as BotRequestLike[], settings, now)

  const claimed = []
  for (const w of waiting) {
    const { data: wasClaimed, error: claimError } = await admin.rpc('claim_bot_request_notification', {
      p_request_id: w.id,
      p_kind: w.kind,
      p_renotify_hours: settings.renotifyHours,
    })
    if (claimError) {
      console.error('bot-requests-backstop: claim failed', claimError.message)
      continue
    }
    if (wasClaimed) claimed.push(w)
  }

  const message = buildBackstopMessage(claimed, now)
  const channels = { push: false, email: false }

  if (message) {
    try {
      await sendPushToAdmins({ title: message.title, body: message.body, url: '/bot-requests', tag: 'bot-requests-backstop' })
      channels.push = true
    } catch (err) {
      console.error('bot-requests-backstop: push failed', err instanceof Error ? err.message : err)
    }

    if (settings.emailEnabled) {
      try {
        const html = `<p>${escapeHtml(message.title)}</p><pre>${escapeHtml(message.body)}</pre><p><a href="https://app.savagechainsaws.com/bot-requests">Open the Bot Request Inbox</a></p>`
        const result = await sendEmail({ to: settings.email, subject: message.title, html })
        channels.email = result.ok
        if (!result.ok) console.error('bot-requests-backstop: email failed', result.error)
      } catch (err) {
        console.error('bot-requests-backstop: email failed', err instanceof Error ? err.message : err)
      }
    }
  }

  return NextResponse.json({ ok: true, waiting: waiting.length, notified: claimed.length, channels })
}

export async function POST() {
  return NextResponse.json({ error: 'Method not allowed' }, { status: 405 })
}
