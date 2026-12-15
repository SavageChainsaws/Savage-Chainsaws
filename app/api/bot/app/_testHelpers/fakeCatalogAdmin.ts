import { vi } from 'vitest'

// Shared fake Supabase admin client for the three bot catalog API route
// test files (catalog-items, customer-catalog-items, catalog-categories).
// Not a route itself - the leading underscore keeps Next.js's router from
// ever treating this directory as a route segment.

export type Row = Record<string, unknown>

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

// A minimal, generic chainable query-builder fake over an in-memory row
// array - supports exactly the operations the catalog routes use
// (select/eq/in/ilike/order/limit/single/maybeSingle/insert/upsert), with
// upsert performing a real insert-or-update against the backing array so a
// test can assert created-vs-updated-vs-unchanged outcomes for real.
export function makeTable(initialRows: Row[] = [], opts: { uniqueBy?: string[] } = {}) {
  const rows: Row[] = [...initialRows]
  let nextId = 1
  const genId = () => `fake-${nextId++}`

  function builder(data: Row[]) {
    const self = {
      eq: (col: string, val: unknown) => builder(data.filter((r) => r[col] === val)),
      in: (col: string, vals: unknown[]) => builder(data.filter((r) => vals.includes(r[col]))),
      ilike: (col: string, pattern: string) => {
        const needle = pattern.replace(/%/g, '').toLowerCase()
        return builder(data.filter((r) => String(r[col] ?? '').toLowerCase().includes(needle)))
      },
      order: () => self,
      limit: () => self,
      single: async () => (data.length ? { data: data[0], error: null } : { data: null, error: { message: 'not found' } }),
      maybeSingle: async () => ({ data: data[0] ?? null, error: null }),
      then: (resolve: (v: { data: Row[]; error: null }) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve, reject),
    }
    return self
  }

  return {
    select: () => builder(rows.slice()),
    insert: (payload: Row) => ({
      select: () => ({
        single: async () => {
          const row = { id: genId(), ...payload }
          rows.push(row)
          return { data: row, error: null }
        },
      }),
    }),
    upsert: (payload: Row, upsertOpts?: { onConflict?: string }) => {
      const conflictCols = upsertOpts?.onConflict ? upsertOpts.onConflict.split(',') : opts.uniqueBy || ['id']
      const idx = rows.findIndex((r) => conflictCols.every((c) => r[c] === payload[c]))
      let row: Row
      if (idx >= 0) {
        row = { ...rows[idx], ...payload }
        rows[idx] = row
      } else {
        row = { id: genId(), ...payload }
        rows.push(row)
      }
      const result = { data: row, error: null }
      return {
        select: () => ({ single: async () => result }),
        then: (resolve: (v: typeof result) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
      }
    },
    update: (payload: Row) => {
      const eqFilters: [string, unknown][] = []
      const self = {
        eq: (col: string, val: unknown) => {
          eqFilters.push([col, val])
          const matched = rows.filter((r) => eqFilters.every(([c, v]) => r[c] === v))
          for (const row of matched) Object.assign(row, payload)
          const result = { data: matched, error: null }
          return {
            eq: self.eq,
            then: (resolve: (v: typeof result) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
          }
        },
      }
      return self
    },
    rows: () => rows,
  }
}

export function makeFakeCatalogAdmin(opts: {
  tokenBotName?: string
  categories?: Row[]
  customers?: Row[]
  catalogItems?: Row[]
  customerCatalogItems?: Row[]
  rateLimited?: boolean
}) {
  const auditRows: Row[] = []
  const idempotencyTable = makeIdempotencyTable()
  const catalogItemsTable = makeTable(opts.catalogItems ?? [], { uniqueBy: ['sku'] })
  const customerCatalogItemsTable = makeTable(opts.customerCatalogItems ?? [], { uniqueBy: ['customer_id', 'catalog_item_id'] })
  const categoriesTable = makeTable(opts.categories ?? [], { uniqueBy: ['slug'] })
  const customersTable = makeTable(opts.customers ?? [], { uniqueBy: ['id'] })

  const admin = {
    from: vi.fn((table: string) => {
      if (table === 'bot_tokens') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              is: vi.fn(() => ({
                maybeSingle: vi.fn(async () => (opts.tokenBotName ? { data: { id: 'tok-1', bot_name: opts.tokenBotName, revoked_at: null } } : { data: null })),
              })),
            })),
          })),
          update: vi.fn(() => ({ eq: vi.fn(async () => ({})) })),
        }
      }
      if (table === 'bot_audit_log') {
        return {
          insert: vi.fn(async (row: Row) => {
            auditRows.push(row)
            return { error: null }
          }),
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              neq: vi.fn(() => ({ gte: vi.fn(async () => ({ count: opts.rateLimited ? 120 : 0 })) })),
            })),
          })),
        }
      }
      if (table === 'bot_idempotency_keys') return idempotencyTable
      if (table === 'catalog_categories') return categoriesTable
      if (table === 'customers') return customersTable
      if (table === 'catalog_items') return catalogItemsTable
      if (table === 'customer_catalog_items') return customerCatalogItemsTable
      throw new Error(`Unexpected table in test fake: ${table}`)
    }),
  }

  return { admin, auditRows, catalogItemsTable, customerCatalogItemsTable }
}

// Takes the already-imported route module (the caller does
// `await import('./route')` itself, so the relative path resolves against
// the TEST FILE, not this helper) rather than a path string.
export async function postJson(
  routeModule: { POST: (req: never) => Promise<Response> },
  admin: ReturnType<typeof makeFakeCatalogAdmin>['admin'],
  body: unknown,
  headers: Record<string, string> = {}
) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
  const request = new Request('http://x/api/bot/app/catalog', {
    method: 'POST',
    headers: { authorization: 'Bearer stem-token', 'content-type': 'application/json', 'idempotency-key': 'key-1', ...headers },
    body: JSON.stringify(body),
  })
  const res = await routeModule.POST(request as never)
  const json = await res.json()
  return { res, json }
}
