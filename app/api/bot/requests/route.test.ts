import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))
vi.mock('@/lib/push', () => ({ sendPushToAdmins: vi.fn().mockResolvedValue(undefined) }))

type Row = Record<string, unknown>

function makeListChain(rows: Row[]) {
  const filters: [string, unknown][] = []
  const chain = {
    eq: vi.fn((col: string, val: unknown) => {
      filters.push([col, val])
      return chain
    }),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    then: (resolve: (v: { data: Row[]; error: null }) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve({ data: rows.filter(r => filters.every(([col, val]) => r[col] === val)), error: null }).then(resolve, reject),
  }
  return chain
}

// A real (in-memory) implementation of the bot_idempotency_keys table's
// claim/replay semantics - not just a stub that always succeeds - so a
// test can exercise an actual second-call replay, not merely assert that
// lib/bot/idempotency.ts (tested on its own elsewhere) was called.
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

function makeFakeAdmin(opts: {
  tokenBotName?: string
  createCount?: number
  existingRequests?: Row[]
  insertError?: { message: string } | null
}) {
  const auditRows: { bot_name: string; action?: string }[] = []
  const inserted: Row[] = []
  const events: Row[] = []
  const requestRows = opts.existingRequests ?? []
  const idempotencyTable = makeIdempotencyTable()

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
          insert: vi.fn(async (row: Row) => {
            auditRows.push(row as { bot_name: string; action?: string })
            return { error: null }
          }),
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              neq: vi.fn(() => ({ gte: vi.fn(async () => ({ count: 0 })) })),
            })),
          })),
        }
      }
      if (table === 'bot_idempotency_keys') {
        return idempotencyTable
      }
      if (table === 'bot_request_events') {
        return { insert: vi.fn(async (row: Row) => { events.push(row); return { error: null } }) }
      }
      if (table === 'bot_requests') {
        return {
          select: vi.fn((_cols: string, selectOpts?: { count?: string; head?: boolean }) => {
            if (selectOpts?.count) {
              return { eq: vi.fn(() => ({ gte: vi.fn(async () => ({ count: opts.createCount ?? 0 })) })) }
            }
            return makeListChain(requestRows)
          }),
          insert: vi.fn((payload: Row) => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => {
                if (opts.insertError) return { data: null, error: opts.insertError }
                const row = { id: 'req-new-1', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', ...payload }
                inserted.push(row)
                return { data: row, error: null }
              }),
            })),
          })),
        }
      }
      throw new Error(`Unexpected table in test fake: ${table}`)
    }),
  }
  return { admin, auditRows, inserted, events }
}

async function postWithAdmin(admin: ReturnType<typeof makeFakeAdmin>['admin'], body: unknown, headers: Record<string, string> = {}) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
  const { POST } = await import('./route')
  const request = new Request('http://x/api/bot/requests', {
    method: 'POST',
    headers: { authorization: 'Bearer stem-token', 'content-type': 'application/json', 'idempotency-key': 'key-1', ...headers },
    body: JSON.stringify(body),
  })
  const res = await POST(request as never)
  const json = await res.json()
  return { res, json }
}

async function callPost(body: unknown, adminOpts: Parameters<typeof makeFakeAdmin>[0], headers: Record<string, string> = {}) {
  const fake = makeFakeAdmin(adminOpts)
  const { res, json } = await postWithAdmin(fake.admin, body, headers)
  return { res, json, auditRows: fake.auditRows, inserted: fake.inserted }
}

async function callGet(query: string, adminOpts: Parameters<typeof makeFakeAdmin>[0]) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  const { admin } = makeFakeAdmin(adminOpts)
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
  const { GET } = await import('./route')
  const request = new NextRequest(`http://x/api/bot/requests${query}`, { headers: { authorization: 'Bearer stem-token' } })
  const res = await GET(request)
  const json = await res.json()
  return { res, json }
}

describe('POST /api/bot/requests', () => {
  beforeEach(() => vi.resetModules())

  const validBody = { title: 'Add a Materials Subtotal row', body: 'Please add it under the Parts table.', category: 'code_change' }

  it('401s with no valid token', async () => {
    const { res } = await callPost(validBody, { tokenBotName: undefined })
    expect(res.status).toBe(401)
  })

  it('creates a request as pending_approval, never letting the body choose otherwise', async () => {
    const { res, json, inserted } = await callPost(validBody, { tokenBotName: 'stem' })
    expect(res.status).toBe(201)
    expect(json.request.title).toBe(validBody.title)
    expect(inserted[0].from_bot).toBe('stem')
    // The insert payload never includes a status/approval field at all -
    // the DB default (and the trigger, independently) is what actually
    // produces pending_approval; this just confirms the route never TRIES
    // to pass one.
    expect(inserted[0].status).toBeUndefined()
  })

  it('rejects an unknown/forbidden field instead of silently ignoring it', async () => {
    const { res, json } = await callPost({ ...validBody, status: 'approved' }, { tokenBotName: 'stem' })
    expect(res.status).toBe(400)
    expect(json.error).toMatch(/status/)
  })

  it('rejects jess_approved_by as a forbidden field', async () => {
    const { res } = await callPost({ ...validBody, jess_approved_by: 'me' }, { tokenBotName: 'app_bot' })
    expect(res.status).toBe(400)
  })

  it('rejects a missing title', async () => {
    const { res } = await callPost({ ...validBody, title: '' }, { tokenBotName: 'stem' })
    expect(res.status).toBe(400)
  })

  it('rejects an invalid category', async () => {
    const { res } = await callPost({ ...validBody, category: 'sabotage' }, { tokenBotName: 'stem' })
    expect(res.status).toBe(400)
  })

  it('rejects an invalid touches value', async () => {
    const { res } = await callPost({ ...validBody, touches: ['delete_prod_db'] }, { tokenBotName: 'stem' })
    expect(res.status).toBe(400)
  })

  it('rejects a body containing what looks like a secret, without storing the matched text', async () => {
    const { res, json, auditRows } = await callPost({ ...validBody, body: 'use sk_live_abcdefghij1234567890 to do this' }, { tokenBotName: 'stem' })
    expect(res.status).toBe(400)
    expect(json.error).toMatch(/possible secret detected/)
    const denied = auditRows.find(r => r.action === 'request_create')
    expect(JSON.stringify(denied)).not.toMatch(/sk_live/)
  })

  it('requires an Idempotency-Key header', async () => {
    const { createAdminClient } = await import('@/lib/supabase/admin')
    const { admin } = makeFakeAdmin({ tokenBotName: 'stem' })
    ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
    const { POST } = await import('./route')
    const request = new Request('http://x/api/bot/requests', {
      method: 'POST',
      headers: { authorization: 'Bearer stem-token', 'content-type': 'application/json' },
      body: JSON.stringify(validBody),
    })
    const res = await POST(request as never)
    expect(res.status).toBe(400)
  })

  it('enforces the dedicated create rate limit (20/hour) independently of the normal 120/min bucket', async () => {
    const { res, json } = await callPost(validBody, { tokenBotName: 'stem', createCount: 20 })
    expect(res.status).toBe(429)
    expect(json.error).toMatch(/Rate limited/)
  })

  it('replays the first attempt\'s result on a retried Idempotency-Key instead of creating a second row', async () => {
    const fake = makeFakeAdmin({ tokenBotName: 'stem' })
    const first = await postWithAdmin(fake.admin, validBody, { 'idempotency-key': 'retry-key' })
    expect(first.res.status).toBe(201)
    expect(fake.inserted).toHaveLength(1)

    const second = await postWithAdmin(fake.admin, validBody, { 'idempotency-key': 'retry-key' })
    // withIdempotency replays the ORIGINAL status code (201 here), just
    // adding the Idempotent-Replay header - unlike the invoice payments
    // route's own RPC-level replay (which the RPC itself reports as 200
    // regardless of the original attempt's status).
    expect(second.res.status).toBe(201)
    expect(second.res.headers.get('Idempotent-Replay')).toBe('true')
    expect(second.json.request.id).toBe(first.json.request.id)
    // Still only ONE row actually created - the second call never re-ran
    // the insert at all.
    expect(fake.inserted).toHaveLength(1)
  })

  it('a different Idempotency-Key is treated as a genuinely new request', async () => {
    const fake = makeFakeAdmin({ tokenBotName: 'stem' })
    await postWithAdmin(fake.admin, validBody, { 'idempotency-key': 'key-a' })
    await postWithAdmin(fake.admin, validBody, { 'idempotency-key': 'key-b' })
    expect(fake.inserted).toHaveLength(2)
  })

  it('429s once the normal per-bot 120/min bucket (shared with that bot\'s other routes) is already full', async () => {
    const { admin } = makeFakeAdmin({ tokenBotName: 'stem' })
    // Simulate the shared bucket (bot_audit_log) already at the 120/min
    // cap for this bot - withAnyBotAuth must still catch this the same
    // way withBotAuth does for every other bot route, since it reuses the
    // exact same checkRateLimit() call.
    const originalFrom = admin.from
    admin.from = vi.fn((table: string) => {
      if (table === 'bot_audit_log') {
        return {
          insert: vi.fn(async () => ({ error: null })),
          select: vi.fn(() => ({ eq: vi.fn(() => ({ neq: vi.fn(() => ({ gte: vi.fn(async () => ({ count: 120 })) })) })) })),
        }
      }
      return originalFrom(table)
    })
    const { res } = await postWithAdmin(admin, validBody)
    expect(res.status).toBe(429)
  })
})

describe('GET /api/bot/requests', () => {
  beforeEach(() => vi.resetModules())

  const rows = [
    { id: 'r1', from_bot: 'stem', status: 'pending_approval', title: 'Stem request' },
    { id: 'r2', from_bot: 'app_bot', status: 'pending_approval', title: 'App Bot request' },
    { id: 'r3', from_bot: 'stem', status: 'done', title: 'Old Stem request' },
  ]

  it('only returns the calling bot\'s own requests, never another bot\'s', async () => {
    const { res, json } = await callGet('', { tokenBotName: 'stem', existingRequests: rows })
    expect(res.status).toBe(200)
    expect(json.requests.map((r: { id: string }) => r.id).sort()).toEqual(['r1', 'r3'])
  })

  it('narrows further with ?status=', async () => {
    const { res, json } = await callGet('?status=done', { tokenBotName: 'stem', existingRequests: rows })
    expect(res.status).toBe(200)
    expect(json.requests.map((r: { id: string }) => r.id)).toEqual(['r3'])
  })

  it('rejects an invalid status filter', async () => {
    const { res } = await callGet('?status=not_a_real_status', { tokenBotName: 'stem', existingRequests: rows })
    expect(res.status).toBe(400)
  })
})
