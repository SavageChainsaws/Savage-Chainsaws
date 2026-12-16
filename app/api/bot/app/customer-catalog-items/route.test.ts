import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { makeFakeCatalogAdmin, postJson, type Row } from '../_testHelpers/fakeCatalogAdmin'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

const customers: Row[] = [{ id: 'cust-a' }, { id: 'cust-b' }]
const catalogItems: Row[] = [
  { id: 'item-1', sku: 'CH-001', name: 'Chain 1' },
  { id: 'item-2', sku: 'CH-002', name: 'Chain 2' },
]

async function callGet(query: string, adminOpts: Parameters<typeof makeFakeCatalogAdmin>[0]) {
  const { createAdminClient } = await import('@/lib/supabase/admin')
  const { admin } = makeFakeCatalogAdmin(adminOpts)
  ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
  const { GET } = await import('./route')
  const request = new NextRequest(`http://x/api/bot/app/customer-catalog-items${query}`, { headers: { authorization: 'Bearer stem-token' } })
  const res = await GET(request)
  const json = await res.json()
  return { res, json }
}

describe('POST /api/bot/app/customer-catalog-items', () => {
  beforeEach(() => vi.resetModules())

  it('401s with no valid token', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: undefined, customers, catalogItems })
    const { res } = await postJson(await import('./route'), admin, { customer_id: 'cust-a', items: [{ sku: 'CH-001', price: 10 }] })
    expect(res.status).toBe(401)
  })

  it('requires customer_id', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const { res } = await postJson(await import('./route'), admin, { items: [{ sku: 'CH-001', price: 10 }] })
    expect(res.status).toBe(400)
  })

  it('404s on an unknown customer_id', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const { res } = await postJson(await import('./route'), admin, { customer_id: 'no-such-customer', items: [{ sku: 'CH-001', price: 10 }] })
    expect(res.status).toBe(404)
  })

  it('requires an Idempotency-Key header', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const { res } = await postJson(await import('./route'), admin, { customer_id: 'cust-a', items: [{ sku: 'CH-001', price: 10 }] }, { 'idempotency-key': '' })
    expect(res.status).toBe(400)
  })

  it('assigns and prices an item for exactly the named customer', async () => {
    const { admin, customerCatalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const { res, json } = await postJson(await import('./route'), admin, { customer_id: 'cust-a', items: [{ sku: 'CH-001', price: 24.99 }] })
    expect(res.status).toBe(200)
    expect(json.results[0]).toMatchObject({ sku: 'CH-001', outcome: 'created' })
    const rows = customerCatalogItemsTable.rows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ customer_id: 'cust-a', catalog_item_id: 'item-1', price: 24.99 })
  })

  it('reprices without affecting another customer with the same sku', async () => {
    const existing: Row[] = [
      { customer_id: 'cust-a', catalog_item_id: 'item-1', price: 20 },
      { customer_id: 'cust-b', catalog_item_id: 'item-1', price: 30 },
    ]
    const { admin, customerCatalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems, customerCatalogItems: existing })
    const { json } = await postJson(await import('./route'), admin, { customer_id: 'cust-a', items: [{ sku: 'CH-001', price: 25 }] })
    expect(json.results[0].outcome).toBe('updated')
    const rows = customerCatalogItemsTable.rows()
    expect(rows.find((r) => r.customer_id === 'cust-a')?.price).toBe(25)
    expect(rows.find((r) => r.customer_id === 'cust-b')?.price).toBe(30) // untouched
  })

  it('a bad item does not fail the whole batch', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const { res, json } = await postJson(await import('./route'), admin, {
      customer_id: 'cust-a',
      items: [
        { sku: 'CH-001', price: 24.99 },
        { sku: 'CH-999', price: 1 }, // does not exist in catalog_items
      ],
    })
    expect(res.status).toBe(200)
    expect(json.totals).toEqual({ created: 1, updated: 0, unchanged: 0, errors: 1 })
    expect(json.results[1].outcome).toBe('error')
  })

  it.each(['cost', 'dealer_cost', 'margin', 'supplier_sku'])('rejects a cost-like field (%s), never storing it', async (field) => {
    const { admin, customerCatalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const { json } = await postJson(await import('./route'), admin, { customer_id: 'cust-a', items: [{ sku: 'CH-001', price: 1, [field]: 1 }] })
    expect(json.results[0].outcome).toBe('error')
    expect(customerCatalogItemsTable.rows()).toHaveLength(0)
  })

  it('rejects a batch over the 500-item limit', async () => {
    const { admin } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const items = Array.from({ length: 501 }, () => ({ sku: 'CH-001', price: 1 }))
    const { res } = await postJson(await import('./route'), admin, { customer_id: 'cust-a', items })
    expect(res.status).toBe(400)
  })

  it('replays the first attempt\'s result on a retried Idempotency-Key', async () => {
    const { admin, customerCatalogItemsTable } = makeFakeCatalogAdmin({ tokenBotName: 'stem', customers, catalogItems })
    const body = { customer_id: 'cust-a', items: [{ sku: 'CH-001', price: 10 }] }
    const first = await postJson(await import('./route'), admin, body, { 'idempotency-key': 'retry-key' })
    const second = await postJson(await import('./route'), admin, body, { 'idempotency-key': 'retry-key' })
    expect(second.res.headers.get('Idempotent-Replay')).toBe('true')
    expect(second.json).toEqual(first.json)
    expect(customerCatalogItemsTable.rows()).toHaveLength(1)
  })
})

describe('GET /api/bot/app/customer-catalog-items', () => {
  beforeEach(() => vi.resetModules())

  it('requires a customer_id query parameter', async () => {
    const { res } = await callGet('', { tokenBotName: 'stem' })
    expect(res.status).toBe(400)
  })

  it("only returns the named customer's own rows", async () => {
    const customerCatalogItems: Row[] = [
      { customer_id: 'cust-a', price: 10, active: true, updated_at: 't', catalog_items: { sku: 'CH-001', name: 'Chain', active: true, catalog_categories: { slug: 'bars-chains' } } },
      { customer_id: 'cust-b', price: 20, active: true, updated_at: 't', catalog_items: { sku: 'CH-002', name: 'Chain 2', active: true, catalog_categories: { slug: 'bars-chains' } } },
    ]
    const { res, json } = await callGet('?customer_id=cust-a', { tokenBotName: 'stem', customerCatalogItems })
    expect(res.status).toBe(200)
    expect(json.items).toHaveLength(1)
    expect(json.items[0].sku).toBe('CH-001')
  })
})
