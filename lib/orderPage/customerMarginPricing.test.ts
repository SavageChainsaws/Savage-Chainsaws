import { describe, it, expect, vi } from 'vitest'
import { loadPricedCustomerCatalog } from './customerMarginPricing'

type Row = Record<string, unknown>

function fakeAdmin(tables: Record<string, Row[] | 'missing'>) {
  return {
    from: vi.fn((table: string) => {
      const source = tables[table]
      const filters: Array<(row: Row) => boolean> = []
      const chain: Record<string, unknown> = {}
      const run = () => {
        if (!source || source === 'missing') return { data: null, error: { message: `missing ${table}` } }
        return { data: source.filter((row) => filters.every((fn) => fn(row))), error: null }
      }
      chain.select = vi.fn(() => chain)
      chain.eq = vi.fn((col: string, val: unknown) => {
        // Nested PostgREST filters (catalog_items.active) are applied by
        // the real query; this fake only needs customer_id / id matching.
        if (!col.includes('.')) filters.push((row) => row[col] === val)
        return chain
      })
      chain.is = vi.fn((col: string, val: unknown) => {
        filters.push((row) => (val == null ? row[col] == null : row[col] === val))
        return chain
      })
      chain.in = vi.fn(() => chain)
      chain.maybeSingle = vi.fn(async () => {
        const result = run()
        if (result.error) return result
        return { data: (result.data || [])[0] ?? null, error: null }
      })
      chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve)
      return chain
    }),
  } as never
}

const catalogRow = {
  customer_id: 'cust-a',
  active: true,
  price: 24.99,
  catalog_item_id: 'item-cr-001',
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
}

describe('loadPricedCustomerCatalog', () => {
  it('reprices from cost and margin without putting cost fields on the result', async () => {
    const admin = fakeAdmin({
      customer_catalog_items: [catalogRow],
      customer_order_sheets: [{ customer_id: 'cust-a', min_margin_pct: 40 }],
      order_page_links: [],
      catalog_item_costs: [
        {
          catalog_item_id: 'item-cr-001',
          cost: 10,
          dealer_cost: 10,
          list_price: 29.99,
          catalog_items: { id: 'item-cr-001', sku: 'CR-001' },
        },
      ],
    })

    const categories = await loadPricedCustomerCatalog(admin, 'cust-a')
    expect(categories[0].items[0].price).toBe(16.99)
    const json = JSON.stringify(categories).toLowerCase()
    expect(json).not.toMatch(/dealer_cost|list_price|min_margin|dealercost|listprice|minmargin/)
    expect(json).not.toMatch(/"cost"/)
  })

  it('keeps catalog prices when the margin tables are missing', async () => {
    const admin = fakeAdmin({
      customer_catalog_items: [catalogRow],
    })
    const categories = await loadPricedCustomerCatalog(admin, 'cust-a')
    expect(categories[0].items[0].price).toBe(24.99)
  })
})
