import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

function makeFakeAdmin() {
  const auditRows: { bot_name: string; action?: string }[] = []
  const admin = {
    from: vi.fn((table: string) => {
      if (table === 'bot_audit_log') {
        return {
          insert: vi.fn(async (row: { bot_name: string; action?: string }) => {
            auditRows.push({ bot_name: row.bot_name, action: row.action })
            return { error: null }
          }),
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              neq: vi.fn(() => ({
                gte: vi.fn(async () => ({ count: 0 })),
              })),
            })),
          })),
        }
      }
      throw new Error(`Unexpected table in test fake: ${table}`)
    }),
  }
  return { admin, auditRows }
}

describe('withInvoiceBotAuth', () => {
  const originalKey = process.env.BOT_API_KEY

  beforeEach(() => {
    vi.resetModules()
    process.env.BOT_API_KEY = 'the-real-shared-secret'
  })

  afterEach(() => {
    process.env.BOT_API_KEY = originalKey
  })

  async function setup() {
    const { createAdminClient } = await import('@/lib/supabase/admin')
    const { admin, auditRows } = makeFakeAdmin()
    ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
    const { withInvoiceBotAuth } = await import('./sharedKeyAuth')
    return { withInvoiceBotAuth, auditRows }
  }

  it('401s with no Authorization header at all', async () => {
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn()
    const res = await withInvoiceBotAuth(new Request('http://x'), 'GET /x', handler)
    expect(res.status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
  })

  it('401s on an empty bearer token', async () => {
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn()
    const res = await withInvoiceBotAuth(new Request('http://x', { headers: { authorization: 'Bearer ' } }), 'GET /x', handler)
    expect(res.status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
  })

  it('401s on a wrong key', async () => {
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn()
    const res = await withInvoiceBotAuth(
      new Request('http://x', { headers: { authorization: 'Bearer definitely-wrong', 'x-bot-caller': 'app_bot' } }),
      'GET /x',
      handler
    )
    expect(res.status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
  })

  it('401s when BOT_API_KEY itself is unset/empty - never falls open', async () => {
    process.env.BOT_API_KEY = ''
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn()
    const res = await withInvoiceBotAuth(
      new Request('http://x', { headers: { authorization: 'Bearer ', 'x-bot-caller': 'app_bot' } }),
      'GET /x',
      handler
    )
    expect(res.status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
  })

  it('tolerates incidental whitespace around the configured key (a trailing newline from pasting into Vercel)', async () => {
    process.env.BOT_API_KEY = 'the-real-shared-secret\n'
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    const res = await withInvoiceBotAuth(
      new Request('http://x', { headers: { authorization: 'Bearer the-real-shared-secret', 'x-bot-caller': 'app_bot' } }),
      'GET /x',
      handler
    )
    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('400s on a valid key with a missing X-Bot-Caller header', async () => {
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn()
    const res = await withInvoiceBotAuth(
      new Request('http://x', { headers: { authorization: 'Bearer the-real-shared-secret' } }),
      'GET /x',
      handler
    )
    expect(res.status).toBe(400)
    expect(handler).not.toHaveBeenCalled()
  })

  it('400s on a valid key with an invalid X-Bot-Caller value', async () => {
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn()
    const res = await withInvoiceBotAuth(
      new Request('http://x', { headers: { authorization: 'Bearer the-real-shared-secret', 'x-bot-caller': 'someone_else' } }),
      'GET /x',
      handler
    )
    expect(res.status).toBe(400)
    expect(handler).not.toHaveBeenCalled()
  })

  it('calls the handler with the caller identity on a valid key + caller', async () => {
    const { withInvoiceBotAuth } = await setup()
    const handler = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    const res = await withInvoiceBotAuth(
      new Request('http://x', { headers: { authorization: 'Bearer the-real-shared-secret', 'x-bot-caller': 'stem' } }),
      'GET /x',
      handler
    )
    expect(res.status).toBe(200)
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ caller: 'stem' }))
  })

  it('audits a bad-key denial under a namespaced label, never a plain caller name', async () => {
    const { withInvoiceBotAuth, auditRows } = await setup()
    await withInvoiceBotAuth(new Request('http://x', { headers: { authorization: 'Bearer wrong' } }), 'GET /x', vi.fn())
    expect(auditRows).toHaveLength(1)
    expect(auditRows[0].bot_name).toBe('anonymous')
  })
})
