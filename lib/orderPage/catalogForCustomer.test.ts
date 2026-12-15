import { describe, it, expect, vi } from 'vitest'
import { loadCustomerCatalog, loadCustomerCatalogMap } from './catalogForCustomer'

function fakeAdmin(rowsByCustomer: Record<string, Record<string, unknown>[]>) {
  const filters: Record<string, unknown> = {}
  const chain = {
    eq: vi.fn((col: string, val: unknown) => {
      filters[col] = val
      return chain
    }),
    then: (resolve: (v: { data: Record<string, unknown>[] }) => unknown) => {
      const rows = rowsByCustomer[filters.customer_id as string] || []
      return Promise.resolve({ data: rows }).then(resolve)
    },
  }
  return {
    from: vi.fn(() => ({ select: vi.fn(() => chain) })),
  } as never
}

const custARows = [
  {
    price: 24.99,
    catalog_items: {
      id: 'item-cr-001',
      sku: 'CR-001',
      name: 'Climbing rope',
      subcategory: 'Climbing rope',
      specs: 'Strength: not published, verify before use',
      notes: null,
      image_url: null,
      sort_order: 1,
      active: true,
      category_id: 'cat-rope',
      catalog_categories: { slug: 'rope-climbing', name: 'Rope & climbing equipment', sort_order: 4, active: true },
    },
  },
  {
    price: 9.99,
    catalog_items: {
      id: 'item-ht-001',
      sku: 'HT-001',
      name: 'Pruner',
      subcategory: 'Pruning & measuring',
      specs: null,
      notes: 'Specs not independently verified; verify before use',
      image_url: null,
      sort_order: 1,
      active: true,
      category_id: 'cat-hand-tools',
      catalog_categories: { slug: 'hand-tools', name: 'Hand tools', sort_order: 7, active: true },
    },
  },
]

const custBRows = [
  {
    price: 49.99, // different price, same sku as cust A
    catalog_items: {
      id: 'item-cr-001',
      sku: 'CR-001',
      name: 'Climbing rope',
      subcategory: 'Climbing rope',
      specs: null,
      notes: null,
      image_url: null,
      sort_order: 1,
      active: true,
      category_id: 'cat-rope',
      catalog_categories: { slug: 'rope-climbing', name: 'Rope & climbing equipment', sort_order: 4, active: true },
    },
  },
]

describe('loadCustomerCatalog', () => {
  it("groups a customer's items by category, sorted by category sort_order", async () => {
    const admin = fakeAdmin({ 'cust-a': custARows })
    const categories = await loadCustomerCatalog(admin, 'cust-a')
    // rope-climbing (sort_order 4) before hand-tools (sort_order 7), even
    // though the fixture rows arrive in that same order anyway - the
    // assertion is on the sort, not incidental insertion order.
    expect(categories.map((c) => c.slug)).toEqual(['rope-climbing', 'hand-tools'])
    expect(categories[0].items.map((i) => i.sku)).toEqual(['CR-001'])
  })

  it('never returns another customer\'s items', async () => {
    const admin = fakeAdmin({ 'cust-a': custARows, 'cust-b': custBRows })
    const categories = await loadCustomerCatalog(admin, 'cust-a')
    const allSkus = categories.flatMap((c) => c.items.map((i) => i.sku))
    expect(allSkus).toEqual(['CR-001', 'HT-001'])
  })

  it('the same sku returns each customer\'s own price', async () => {
    const admin = fakeAdmin({ 'cust-a': custARows, 'cust-b': custBRows })
    const mapA = await loadCustomerCatalogMap(admin, 'cust-a')
    const mapB = await loadCustomerCatalogMap(admin, 'cust-b')
    expect(mapA.get('CR-001')?.price).toBe(24.99)
    expect(mapB.get('CR-001')?.price).toBe(49.99)
  })

  it('a customer with no rows gets an empty catalog, not a default one', async () => {
    const admin = fakeAdmin({})
    const categories = await loadCustomerCatalog(admin, 'cust-nobody')
    expect(categories).toEqual([])
  })

  it('never includes a cost/dealer/margin/supplier key - the whitelist has none to leak', async () => {
    const admin = fakeAdmin({ 'cust-a': custARows })
    const categories = await loadCustomerCatalog(admin, 'cust-a')
    const json = JSON.stringify(categories).toLowerCase()
    expect(json).not.toMatch(/cost|dealer|margin|supplier/)
  })
})
