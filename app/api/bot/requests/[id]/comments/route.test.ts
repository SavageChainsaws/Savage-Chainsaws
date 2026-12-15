import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))
vi.mock('@/lib/push', () => ({ sendPushToAdmins: vi.fn().mockResolvedValue(undefined) }))

// A real (in-memory) implementation of the bot_idempotency_keys table's
// claim/replay semantics - see app/api/bot/requests/route.test.ts for the
// same helper and why it's a real Map, not a stub that always succeeds.
function makeIdempotencyTable() {
  const store = new Map<string, { response_status: number | null; response_body: unknown; created_at: string }>()
  const keyOf = (botName: string, endpoint: string, idKey: string) => `${botName}:${endpoint}:${idKey}`
  return {
    insert: vi.fn(async (row: { bot_name: string; endpoint: string; idempotency_key: string }) => {
      const k = keyOf(row.bot_name, row.endpoint, row.idempotency_key)
      if (store.has(k)) return { error: { code: '23505', message: 'duplicate key' } }
      store.set(k, { response_status: null, response_body: null, created_at: new Date().toISOString() })
      return { error: null }
    }),
    select: vi.fn(() => ({
      eq: vi.fn((_c1: string, botName: string) => ({
        eq: vi.fn((_c2: string, endpoint: string) => ({
          eq: vi.fn((_c3: string, idKey: string) => ({
            maybeSingle: vi.fn(async () => ({ data: store.get(keyOf(botName, endpoint, idKey)) ?? null })),
          })),
        })),
      })),
    })),
    update: vi.fn((payload: { response_status: number; response_body: unknown }) => ({
      eq: vi.fn((_c1: string, botName: string) => ({
        eq: vi.fn((_c2: string, endpoint: string) => ({
          eq: vi.fn(async (_c3: string, idKey: string) => {
            const k = keyOf(botName, endpoint, idKey)
            const existing = store.get(k)
            if (existing) store.set(k, { ...existing, ...payload })
            return {}
          }),
        })),
      })),
    })),
  }
}

function makeFakeAdmin(opts: { tokenBotName?: string; request?: { id: string; status: string; title: string } | null }) {
  const auditRows: { bot_name: string; action?: string; outcome?: string }[] = []
  const events: Record<string, unknown>[] = []
  const idempotencyTable = makeIdempotencyTable()
  let requestStatus = opts.request?.status

  const admin = {
    from: vi.fn((table: string) => {
      if (table === 'bot_tokens') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              is: vi.fn(() => ({
                maybeSingle: vi.fn(async () =>
                  opts.tokenBotName ? { data: { id: 'tok-1', bot_name: opts.tokenBotName, revoked_at: null } } : { data: null }
                ),
              })),
            })),
          })),
          update: vi.fn(() => ({ eq: vi.fn(async () => ({})) })),
        }
      }
      if (table === 'bot_audit_log') {
        return {
          insert: vi.fn(async (row: Record<string, unknown>) => {
            auditRows.push(row as { bot_name: string; action?: string; outcome?: string })
            return { error: null }
          }),
          select: vi.fn(() => ({ eq: vi.fn(() => ({ neq: vi.fn(() => ({ gte: vi.fn(async () => ({ count: 0 })) })) })) })),
        }
      }
      if (table === 'bot_idempotency_keys') {
        return idempotencyTable
      }
      if (table === 'bot_request_events') {
        return { insert: vi.fn(async (row: Record<string, unknown>) => { events.push(row); return { error: null } }) }
      }
      if (table === 'bot_requests') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              eq: vi.fn(() => ({
                maybeSingle: vi.fn(async () =>
                  opts.request ? { data: { id: opts.request.id, status: requestStatus, title: opts.request.title } } : { data: null }
                ),
              })),
            })),
          })),
          update: vi.fn((payload: { status: string }) => ({
            eq: vi.fn(async () => {
              requestStatus = payload.status
              return { error: null }
            }),
          })),
        }
      }
      if (table === 'bot_request_comments') {
        return {
          insert: vi.fn((payload: Record<string, unknown>) => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => ({
                data: { id: 'comment-1', created_at: '2026-01-01T00:00:00.000Z', ...payload },
                error: null,
              })),
            })),
          })),
        }
      }
      throw new Error(`Unexpected table in test fake: ${table}`)
    }),
  }
  return { admin, auditRows, events, getStatus: () => requestStatus }
}

async function postWithAdmin(admin: ReturnType<typeof makeFakeAdmin>['admin'], body: unknown, headers: Record<string, string> = {}) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
  const { POST } = await import('./route')
  const request = new Request('http://x/api/bot/requests/req-1/comments', {
    method: 'POST',
    headers: { authorization: 'Bearer token', 'content-type': 'application/json', 'idempotency-key': 'key-1', ...headers },
    body: JSON.stringify(body),
  })
  const res = await POST(request as never, { params: Promise.resolve({ id: 'req-1' }) })
  const json = await res.json()
  return { res, json }
}

async function post(body: unknown, opts: Parameters<typeof makeFakeAdmin>[0], headers: Record<string, string> = {}) {
  const fake = makeFakeAdmin(opts)
  const { res, json } = await postWithAdmin(fake.admin, body, headers)
  return { res, json, ...fake }
}

describe('POST /api/bot/requests/:id/comments', () => {
  beforeEach(() => vi.resetModules())

  it('404s when the request does not exist or is not the caller\'s own', async () => {
    const { res } = await post({ body: 'hello' }, { tokenBotName: 'stem', request: null })
    expect(res.status).toBe(404)
  })

  it('409s on a done request', async () => {
    const { res, json } = await post({ body: 'hello' }, { tokenBotName: 'stem', request: { id: 'req-1', status: 'done', title: 'X' } })
    expect(res.status).toBe(409)
    expect(json.error).toMatch(/done/)
  })

  it('409s on a rejected request', async () => {
    const { res } = await post({ body: 'hello' }, { tokenBotName: 'stem', request: { id: 'req-1', status: 'rejected', title: 'X' } })
    expect(res.status).toBe(409)
  })

  it('allows a comment on pending_approval and leaves status unchanged', async () => {
    const { res, json } = await post({ body: 'just a note' }, { tokenBotName: 'stem', request: { id: 'req-1', status: 'pending_approval', title: 'X' } })
    expect(res.status).toBe(201)
    expect(json.status).toBe('pending_approval')
  })

  it('moves needs_info back to pending_approval when the bot replies', async () => {
    const { res, json, getStatus } = await post(
      { body: 'Here is the answer you asked for.' },
      { tokenBotName: 'stem', request: { id: 'req-1', status: 'needs_info', title: 'X' } }
    )
    expect(res.status).toBe(201)
    expect(json.status).toBe('pending_approval')
    expect(getStatus()).toBe('pending_approval')
  })

  it('rejects a comment containing what looks like a secret', async () => {
    const { res, json } = await post(
      { body: 'the key is sk_live_abcdefghij1234567890' },
      { tokenBotName: 'stem', request: { id: 'req-1', status: 'pending_approval', title: 'X' } }
    )
    expect(res.status).toBe(400)
    expect(json.error).toMatch(/possible secret detected/)
  })

  it('rejects an empty comment', async () => {
    const { res } = await post({ body: '   ' }, { tokenBotName: 'stem', request: { id: 'req-1', status: 'pending_approval', title: 'X' } })
    expect(res.status).toBe(400)
  })

  it('replays the first attempt\'s result on a retried Idempotency-Key instead of adding a second comment', async () => {
    const fake = makeFakeAdmin({ tokenBotName: 'stem', request: { id: 'req-1', status: 'pending_approval', title: 'X' } })
    const first = await postWithAdmin(fake.admin, { body: 'just a note' }, { 'idempotency-key': 'retry-key' })
    expect(first.res.status).toBe(201)

    const second = await postWithAdmin(fake.admin, { body: 'just a note' }, { 'idempotency-key': 'retry-key' })
    expect(second.res.status).toBe(201)
    expect(second.res.headers.get('Idempotent-Replay')).toBe('true')
    expect(second.json.comment.id).toBe(first.json.comment.id)
  })
})
