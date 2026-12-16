import { describe, it, expect, vi } from 'vitest'
import {
  isApprovedWaiting,
  isPendingWaiting,
  classifyWaitingRequests,
  buildBackstopMessage,
  loadBackstopSettings,
  DEFAULT_BACKSTOP_SETTINGS,
  type BotRequestLike,
} from './backstopNotifier'

const NOW = new Date('2026-12-15T12:00:00.000Z')

function minutesAgo(n: number): string {
  return new Date(NOW.getTime() - n * 60_000).toISOString()
}

describe('isApprovedWaiting', () => {
  it('is false for a non-approved status', () => {
    expect(isApprovedWaiting({ status: 'pending_approval', jess_approved_at: minutesAgo(60), updated_at: minutesAgo(60) }, 30, NOW)).toBe(false)
  })
  it('is false when approved but under the threshold', () => {
    expect(isApprovedWaiting({ status: 'approved', jess_approved_at: minutesAgo(10), updated_at: minutesAgo(10) }, 30, NOW)).toBe(false)
  })
  it('is true once past the threshold', () => {
    expect(isApprovedWaiting({ status: 'approved', jess_approved_at: minutesAgo(31), updated_at: minutesAgo(31) }, 30, NOW)).toBe(true)
  })
  it('falls back to updated_at when jess_approved_at is null', () => {
    expect(isApprovedWaiting({ status: 'approved', jess_approved_at: null, updated_at: minutesAgo(40) }, 30, NOW)).toBe(true)
  })
})

describe('isPendingWaiting', () => {
  it('is false for a non-pending status', () => {
    expect(isPendingWaiting({ status: 'approved', created_at: minutesAgo(60) }, 15, NOW)).toBe(false)
  })
  it('is false under the threshold', () => {
    expect(isPendingWaiting({ status: 'pending_approval', created_at: minutesAgo(5) }, 15, NOW)).toBe(false)
  })
  it('is true past the threshold', () => {
    expect(isPendingWaiting({ status: 'pending_approval', created_at: minutesAgo(16) }, 15, NOW)).toBe(true)
  })
})

describe('classifyWaitingRequests', () => {
  const rows: BotRequestLike[] = [
    { id: 'a', from_bot: 'stem', title: 'Old approved', priority: 'normal', status: 'approved', jess_approved_at: minutesAgo(45), updated_at: minutesAgo(45), created_at: minutesAgo(100) },
    { id: 'b', from_bot: 'app_bot', title: 'Fresh approved', priority: 'high', status: 'approved', jess_approved_at: minutesAgo(5), updated_at: minutesAgo(5), created_at: minutesAgo(20) },
    { id: 'c', from_bot: 'stem', title: 'Old pending', priority: 'low', status: 'pending_approval', jess_approved_at: null, updated_at: minutesAgo(20), created_at: minutesAgo(20) },
    { id: 'd', from_bot: 'stem', title: 'Done, ignored', priority: 'normal', status: 'done', jess_approved_at: minutesAgo(999), updated_at: minutesAgo(999), created_at: minutesAgo(999) },
    { id: 'e', from_bot: 'stem', title: 'In progress, ignored', priority: 'normal', status: 'in_progress', jess_approved_at: minutesAgo(999), updated_at: minutesAgo(999), created_at: minutesAgo(999) },
  ]

  it('only includes approved-past-threshold and pending-past-threshold rows', () => {
    const waiting = classifyWaitingRequests(rows, DEFAULT_BACKSTOP_SETTINGS, NOW)
    expect(waiting.map(w => w.id).sort()).toEqual(['a', 'c'])
  })

  it('tags each with the right kind', () => {
    const waiting = classifyWaitingRequests(rows, DEFAULT_BACKSTOP_SETTINGS, NOW)
    expect(waiting.find(w => w.id === 'a')?.kind).toBe('approved_waiting')
    expect(waiting.find(w => w.id === 'c')?.kind).toBe('pending_waiting')
  })

  it('ignores done/in_progress/needs_info/rejected regardless of age', () => {
    const waiting = classifyWaitingRequests(rows, DEFAULT_BACKSTOP_SETTINGS, NOW)
    expect(waiting.find(w => w.id === 'd')).toBeUndefined()
    expect(waiting.find(w => w.id === 'e')).toBeUndefined()
  })
})

describe('buildBackstopMessage', () => {
  it('returns null for an empty list - never an empty notification', () => {
    expect(buildBackstopMessage([], NOW)).toBeNull()
  })

  it('combines approved and pending counts into one message', () => {
    const msg = buildBackstopMessage(
      [
        { id: 'a', fromBot: 'stem', title: 'X', priority: 'normal', kind: 'approved_waiting', waitingSince: minutesAgo(47) },
        { id: 'b', fromBot: 'stem', title: 'Y', priority: 'normal', kind: 'pending_waiting', waitingSince: minutesAgo(20) },
      ],
      NOW
    )
    expect(msg?.title).toMatch(/1 approved request waiting for Claude \(oldest 47 min\)/)
    expect(msg?.title).toMatch(/1 request waiting for your approval/)
  })

  it('never includes request body text, only bot name and title', () => {
    const msg = buildBackstopMessage(
      [{ id: 'a', fromBot: 'stem', title: 'Some title', priority: 'normal', kind: 'approved_waiting', waitingSince: minutesAgo(31) }],
      NOW
    )
    expect(msg?.body).toContain('Stem: Some title')
  })

  it('caps the listed titles and shows a remainder count', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `r${i}`,
      fromBot: 'stem',
      title: `Request ${i}`,
      priority: 'normal' as const,
      kind: 'approved_waiting' as const,
      waitingSince: minutesAgo(31 + i),
    }))
    const msg = buildBackstopMessage(many, NOW)
    expect(msg?.body.split('\n')).toHaveLength(6) // 5 listed + 1 "+N more" line
    expect(msg?.body).toMatch(/\+3 more/)
  })
})

describe('loadBackstopSettings', () => {
  function fakeAdmin(rows: { key: string; value: string }[]) {
    return {
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          in: vi.fn(async () => ({ data: rows })),
        })),
      })),
    } as never
  }

  it('falls back to every default when shop_settings has no rows', async () => {
    const settings = await loadBackstopSettings(fakeAdmin([]))
    expect(settings).toEqual(DEFAULT_BACKSTOP_SETTINGS)
  })

  it('reads overrides and leaves everything else at default', async () => {
    const settings = await loadBackstopSettings(
      fakeAdmin([
        { key: 'bot_backstop_approved_wait_minutes', value: '60' },
        { key: 'bot_backstop_email_enabled', value: 'false' },
      ])
    )
    expect(settings.approvedWaitMinutes).toBe(60)
    expect(settings.emailEnabled).toBe(false)
    expect(settings.pendingWaitMinutes).toBe(DEFAULT_BACKSTOP_SETTINGS.pendingWaitMinutes)
  })

  it('the kill switch (bot_backstop_enabled=false) is honored', async () => {
    const settings = await loadBackstopSettings(fakeAdmin([{ key: 'bot_backstop_enabled', value: 'false' }]))
    expect(settings.enabled).toBe(false)
  })

  it('ignores a garbage numeric override rather than using it', async () => {
    const settings = await loadBackstopSettings(fakeAdmin([{ key: 'bot_backstop_renotify_hours', value: 'not-a-number' }]))
    expect(settings.renotifyHours).toBe(DEFAULT_BACKSTOP_SETTINGS.renotifyHours)
  })
})
