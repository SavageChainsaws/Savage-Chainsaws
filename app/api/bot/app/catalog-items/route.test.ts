import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { makeFakeCatalogAdmin, postJson, type Row } from '../_testHelpers/fakeCatalogAdmin'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

const categories: Row[] = [{ id: 'cat-rope', slug: 'rope-climbing', name: 'Rope & climbing equipment', sort_order: 4, active: true }]
const customers: Row[] = [{ id: 'cust-a' }, { id: 'cust-b' }]

async function callGet(query: string, adminOpts: Parameters<typeof makeFakeCatalogAdmin>[0]) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  const { admin } = makeFakeCatalogAdmin(adminOpts)
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
  const { GET } = await import('./route')
  const request = new NextRequest(`http://x/api/bot/app/catalog-items${query}`, { headers: { authorization: 'Bearer stem-token' } })
  const res = await GET(request)
  const json = await res.json()
  return { res, json }
}

describe('POST /api/bot/app/catalog-items', () => {
  beforeEach(() => vi.resetModules())

  it('401s with no valid token', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: undefined, categories })
    const { res } = await postJson(await import('./route'), admin, { items: [{ sku: 'CR-001', name: 'Rope', category: 'rope-climbing' }] })
    expect(res.status).toBe(401)
  })

  it('401s for a bot other than stem (e.g. app_bot)', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'app_bot', categories })
    const { res } = await postJson(await import('./route'), admin, { items: [{ sku: 'CR-001', name: 'Rope', category: 'rope-climbing' }] })
    expect(res.status).toBe(401)
  })

  it('requires an Idempotency-Key header', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories })
    const { res } = await postJson(await import('./route'), admin, { items: [{ sku: 'CR-001', name: 'Rope', category: 'rope-climbing' }] }, { 'idempotency-key': '' })
    expect(res.status).toBe(400)
  })

  it('creates a new master item', async () => {
    const { admin, catalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories })
    const { res, json } = await postJson(await import('./route'), admin, { items: [{ sku: 'CR-001', name: 'Climbing rope', category: 'rope-climbing' }] })
    expect(res.status).toBe(200)
    expect(json.results[0]).toMatchObject({ sku: 'CR-001', outcome: 'created' })
    expect(json.totals).toEqual({ created: 1, updated: 0, unchanged: 0, errors: 0 })
    expect(catalogItemsTable.rows()).toHaveLength(1)
  })

  it('reports unchanged on a replay-equivalent upsert, and updated when a field actually changes', async () => {
    const existing: Row[] = [
      { id: 'item-1', sku: 'CR-001', name: 'Climbing rope', category_id: 'cat-rope', subcategory: null, specs: null, notes: null, active: true, image_url: null, sort_order: null },
    ]
    const { admin: admin1 } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories, catalogItems: existing })
    const unchanged = await postJson(await import('./route'), admin1, { items: [{ sku: 'CR-001', name: 'Climbing rope', category: 'rope-climbing' }] }, { 'idempotency-key': 'k2' })
    expect(unchanged.json.results[0].outcome).toBe('unchanged')

    const { admin: admin2 } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories, catalogItems: existing })
    const updated = await postJson(await import('./route'), admin2, { items: [{ sku: 'CR-001', name: 'Climbing rope (new)', category: 'rope-climbing' }] }, { 'idempotency-key': 'k3' })
    expect(updated.json.results[0].outcome).toBe('updated')
  })

  it('a bad item does not fail the whole batch', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories })
    const { res, json } = await postJson(await import('./route'), admin, {
      items: [
        { sku: 'CR-001', name: 'Good rope', category: 'rope-climbing' },
        { sku: 'bad sku here', name: 'Bad', category: 'rope-climbing' },
      ],
    })
    expect(res.status).toBe(200)
    expect(json.totals).toEqual({ created: 1, updated: 0, unchanged: 0, errors: 1 })
    expect(json.results[1].outcome).toBe('error')
  })

  it('rejects an unknown category as a per-item error', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories })
    const { json } = await postJson(await import('./route'), admin, { items: [{ sku: 'CR-001', name: 'Rope', category: 'no-such-category' }] })
    expect(json.results[0].outcome).toBe('error')
    expect(json.results[0].error).toMatch(/unknown category/)
  })

  it('rejects an unknown customer_id inside assign as a per-item error', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories, customers })
    const { json } = await postJson(await import('./route'), admin, {
      items: [{ sku: 'CR-001', name: 'Rope', category: 'rope-climbing', assign: [{ customer_id: 'no-such-customer', price: 24.99 }] }],
    })
    expect(json.results[0].outcome).toBe('error')
    expect(json.results[0].error).toMatch(/unknown customer_id/)
  })

  it.each(['cost', 'dealer_cost', 'margin', 'supplier_sku'])('rejects a cost-like field (%s) as a per-item error, never storing it', async (field) => {
    const { admin, catalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories })
    const { json } = await postJson(await import('./route'), admin, { items: [{ sku: 'CR-001', name: 'Rope', category: 'rope-climbing', [field]: 1 }] })
    expect(json.results[0].outcome).toBe('error')
    expect(catalogItemsTable.rows()).toHaveLength(0)
  })

  it('rejects a batch over the 200-item limit', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories })
    const items = Array.from({ length: 201 }, (_, i) => ({ sku: `CR-${i}`, name: 'Rope', category: 'rope-climbing' }))
    const { res } = await postJson(await import('./route'), admin, { items })
    expect(res.status).toBe(400)
  })

  it('assigning an item to one customer never creates or affects a row for another customer', async () => {
    const { admin, customerCatalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories, customers })
    await postJson(await import('./route'), admin, {
      items: [{ sku: 'CR-001', name: 'Rope', category: 'rope-climbing', assign: [{ customer_id: 'cust-a', price: 24.99 }] }],
    })
    const rows = customerCatalogItemsTable.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0].customer_id).toBe('cust-a')
    expect(rows.some((r) => r.customer_id === 'cust-b')).toBe(false)
  })

  it('replays the first attempt\'s result on a retried Idempotency-Key instead of upserting twice', async () => {
    const { admin, catalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', categories })
    const body = { items: [{ sku: 'CR-001', name: 'Rope', category: 'rope-climbing' }] }
    const first = await postJson(await import('./route'), admin, body, { 'idempotency-key': 'retry-key' })
    expect(first.res.status).toBe(200)
    expect(first.json.totals.created).toBe(1)

    const second = await postJson(await import('./route'), admin, body, { 'idempotency-key': 'retry-key' })
    expect(second.res.headers.get('Idempotent-Replay')).toBe('true')
    expect(second.json).toEqual(first.json)
    expect(catalogItemsTable.rows()).toHaveLength(1)
  })
})

describe('GET /api/bot/app/catalog-items', () => {
  beforeEach(() => vi.resetModules())

  it('returns items with their category slug flattened in', async () => {
    const catalogItems: Row[] = [
      { id: 'item-1', sku: 'CR-001', name: 'Climbing rope', subcategory: null, specs: null, notes: null, active: true, image_url: null, sort_order: 1, created_at: 't', updated_at: 't', catalog_categories: { slug: 'rope-climbing' } },
    ]
    const { res, json } = await callGet('', { tokenBotName: 'stem', catalogItems })
    expect(res.status).toBe(200)
    expect(json.items[0]).toMatchObject({ sku: 'CR-001', category: 'rope-climbing' })
  })

  it('401s for a non-stem bot', async () => {
    const { res } = await callGet('', { tokenBotName: 'app_bot' })
    expect(res.status).toBe(401)
  })
})
