import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))
vi.mock('@/lib/push', () => ({ sendPushToAdmins: vi.fn() }))
vi.mock('@/lib/email', () => ({ sendEmail: vi.fn() }))

type Row = Record<string, unknown>

function makeFakeAdmin(opts: {
  shopSettings?: { key: string; value: string }[]
  botRequests?: Row[]
  claimResults?: Record<string, boolean>
}) {
  const fromCalls: string[] = []
  const rpcCalls: { name: string; args: unknown }[] = []
  const claimResults = opts.claimResults ?? {}

  const admin = {
    from: vi.fn((table: string) => {
      fromCalls.push(table)
      if (table === 'shop_settings') {
        return { select: vi.fn(() => ({ in: vi.fn(async () => ({ data: opts.shopSettings ?? [] })) })) }
      }
      if (table === 'bot_requests') {
        return { select: vi.fn(() => ({ in: vi.fn(async () => ({ data: opts.botRequests ?? [], error: null })) })) }
      }
      // Any write-shaped table access (bot_request_comments, bot_request_events,
      // or any mutating call on bot_requests itself) should never happen -
      // if the route ever reaches here, the safety test below catches it
      // by inspecting fromCalls, but throwing here too makes a real bug
      // fail loudly instead of returning a quietly-wrong empty result.
      throw new Error(`Unexpected table access in test fake: ${table}`)
    }),
    rpc: vi.fn(async (name: string, args: { p_request_id: string }) => {
      rpcCalls.push({ name, args })
      if (name !== 'claim_bot_request_notification') {
        throw new Error(`Unexpected RPC in test fake: ${name}`)
      }
      return { data: claimResults[args.p_request_id] ?? false, error: null }
    }),
  }
  return { admin, fromCalls, rpcCalls }
}

async function callRoute(opts: Parameters<typeof makeFakeAdmin>[0], headers: Record<string, string> = {}) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  const fake = makeFakeAdmin(opts)
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(fake.admin)
  const { GET } = await import('./route')
  const request = new Request('http://x/api/cron/bot-requests-backstop', { headers })
  const res = await GET(request as never)
  const json = await res.json()
  return { res, json, ...fake }
}

describe('GET /api/cron/bot-requests-backstop', () => {
  const originalSecret = process.env.CRON_SECRET

  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    process.env.CRON_SECRET = 'test-cron-secret'
    const { sendPushToAdmins } = await import('@/lib/push')
    const { sendEmail } = await import('@/lib/email')
    ;(sendPushToAdmins as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    ;(sendEmail as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    process.env.CRON_SECRET = originalSecret
  })

  it('401s with no Authorization header', async () => {
    const { res } = await callRoute({})
    expect(res.status).toBe(401)
  })

  it('401s with the wrong secret', async () => {
    const { res } = await callRoute({}, { authorization: 'Bearer wrong-secret' })
    expect(res.status).toBe(401)
  })

  it('fails closed (401) when CRON_SECRET itself is unset, even with a header present', async () => {
    delete process.env.CRON_SECRET
    const { res } = await callRoute({}, { authorization: 'Bearer anything' })
    expect(res.status).toBe(401)
  })

  it('never logs or echoes the secret in the response', async () => {
    const { res, json } = await callRoute({}, { authorization: 'Bearer wrong-secret' })
    expect(res.status).toBe(401)
    expect(JSON.stringify(json)).not.toMatch(/wrong-secret/)
  })

  it('rejects POST', async () => {
    const { POST } = await import('./route')
    const res = await POST()
    expect(res.status).toBe(405)
  })

  it('the kill switch (bot_backstop_enabled=false) stops everything with no detection at all', async () => {
    const { sendPushToAdmins } = await import('@/lib/push')
    const { res, json, fromCalls } = await callRoute(
      { shopSettings: [{ key: 'bot_backstop_enabled', value: 'false' }] },
      { authorization: 'Bearer test-cron-secret' }
    )
    expect(res.status).toBe(200)
    expect(json.skipped).toBeTruthy()
    expect(fromCalls).not.toContain('bot_requests')
    expect(sendPushToAdmins).not.toHaveBeenCalled()
  })

  it('detects an approved-and-waiting request past the default threshold', async () => {
    const old = new Date(Date.now() - 45 * 60_000).toISOString()
    const { res, json } = await callRoute(
      {
        botRequests: [{ id: 'req-1', from_bot: 'stem', title: 'Old approved', priority: 'normal', status: 'approved', jess_approved_at: old, updated_at: old, created_at: old }],
        claimResults: { 'req-1': true },
      },
      { authorization: 'Bearer test-cron-secret' }
    )
    expect(res.status).toBe(200)
    expect(json.waiting).toBe(1)
    expect(json.notified).toBe(1)
  })

  it('does not notify for a request that is waiting but not yet due for a re-notify (claim returns false)', async () => {
    const old = new Date(Date.now() - 45 * 60_000).toISOString()
    const { sendPushToAdmins } = await import('@/lib/push')
    const { res, json } = await callRoute(
      {
        botRequests: [{ id: 'req-1', from_bot: 'stem', title: 'Old approved', priority: 'normal', status: 'approved', jess_approved_at: old, updated_at: old, created_at: old }],
        claimResults: { 'req-1': false },
      },
      { authorization: 'Bearer test-cron-secret' }
    )
    expect(res.status).toBe(200)
    expect(json.waiting).toBe(1)
    expect(json.notified).toBe(0)
    expect(sendPushToAdmins).not.toHaveBeenCalled()
  })

  it('sends nothing when nothing is waiting', async () => {
    const { sendPushToAdmins } = await import('@/lib/push')
    const { res, json } = await callRoute({ botRequests: [] }, { authorization: 'Bearer test-cron-secret' })
    expect(res.status).toBe(200)
    expect(json.waiting).toBe(0)
    expect(sendPushToAdmins).not.toHaveBeenCalled()
  })

  it('a push failure still lets the email send and the route still returns 200', async () => {
    const { sendPushToAdmins } = await import('@/lib/push')
    const { sendEmail } = await import('@/lib/email')
    ;(sendPushToAdmins as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('push down'))
    ;(sendEmail as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true })

    const old = new Date(Date.now() - 45 * 60_000).toISOString()
    const { res, json } = await callRoute(
      {
        botRequests: [{ id: 'req-1', from_bot: 'stem', title: 'X', priority: 'normal', status: 'approved', jess_approved_at: old, updated_at: old, created_at: old }],
        claimResults: { 'req-1': true },
      },
      { authorization: 'Bearer test-cron-secret' }
    )
    expect(res.status).toBe(200)
    expect(json.channels.push).toBe(false)
    expect(json.channels.email).toBe(true)
  })

  it('an email failure still lets the push send', async () => {
    const { sendPushToAdmins } = await import('@/lib/push')
    const { sendEmail } = await import('@/lib/email')
    ;(sendPushToAdmins as ReturnType<typeof vi.fn>).mockResolvedValue(undefined)
    ;(sendEmail as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, error: 'resend down' })

    const old = new Date(Date.now() - 45 * 60_000).toISOString()
    const { res, json } = await callRoute(
      {
        botRequests: [{ id: 'req-1', from_bot: 'stem', title: 'X', priority: 'normal', status: 'approved', jess_approved_at: old, updated_at: old, created_at: old }],
        claimResults: { 'req-1': true },
      },
      { authorization: 'Bearer test-cron-secret' }
    )
    expect(res.status).toBe(200)
    expect(json.channels.push).toBe(true)
    expect(json.channels.email).toBe(false)
  })

  it('never reads/writes bot_request_comments or bot_request_events, and never calls a claude_* RPC', async () => {
    const old = new Date(Date.now() - 45 * 60_000).toISOString()
    const { fromCalls, rpcCalls } = await callRoute(
      {
        botRequests: [{ id: 'req-1', from_bot: 'stem', title: 'X', priority: 'normal', status: 'approved', jess_approved_at: old, updated_at: old, created_at: old }],
        claimResults: { 'req-1': true },
      },
      { authorization: 'Bearer test-cron-secret' }
    )
    expect(fromCalls).not.toContain('bot_request_comments')
    expect(fromCalls).not.toContain('bot_request_events')
    expect(rpcCalls.every(c => c.name === 'claim_bot_request_notification')).toBe(true)
    expect(rpcCalls.some(c => c.name.startsWith('claude_'))).toBe(false)
  })
})
