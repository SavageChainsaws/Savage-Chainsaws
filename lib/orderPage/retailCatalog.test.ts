import { describe, it, expect, vi } from 'vitest'
import { loadRetailCatalog, loadRetailCatalogMap, retailSubtotal } from './retailCatalog'

type Row = Record<string, unknown>

function fakeAdmin(opts: {
  items?: Row[]
  assignments?: Row[]
  retailPriceMissing?: boolean
}) {
  return {
    from: vi.fn((table: string) => {
      if (table === 'catalog_items') {
        return {
          select: vi.fn((columns: string) => {
            const chain = {
              eq: vi.fn(() => chain),
              then: (resolve: (v: { data: Row[] | null; error: { message: string; code?: string } | null }) => unknown) => {
                if (opts.retailPriceMissing && columns.includes('retail_price')) {
                  return Promise.resolve({
                    data: null,
                    error: { message: 'column catalog_items.retail_price does not exist', code: 'PGRST204' },
                  }).then(resolve)
                }
                return Promise.resolve({ data: opts.items || [], error: null }).then(resolve)
              },
            }
            return chain
          }),
        }
      }
      if (table === 'customer_catalog_items') {
        return {
          select: vi.fn(() => Promise.resolve({ data: opts.assignments || [], error: null })),
        }
      }
      throw new Error(`unexpected table ${table}`)
    }),
  } as never
}

const rope = {
  id: 'item-cr-001',
  sku: 'CR-001',
  name: 'Climbing rope',
  subcategory: 'Climbing rope',
  specs: '150ft',
  notes: null,
  image_url: null,
  sort_order: 1,
  category_id: 'cat-rope',
  retail_price: 189.99,
  catalog_categories: { slug: 'rope-climbing', name: 'Rope & climbing equipment', sort_order: 4, active: true },
}

const fuel = {
  id: 'item-mt-043',
  sku: 'MT-043',
  name: 'VP 50:1 Premixed Fuel, 1 gal',
  subcategory: null,
  specs: null,
  notes: 'Prices and quantities upon request.',
  image_url: null,
  sort_order: 2,
  category_id: 'cat-maint',
  retail_price: 0,
  catalog_categories: { slug: 'maintenance', name: 'Maintenance Items', sort_order: 8, active: true },
}

describe('loadRetailCatalog', () => {
  it('uses catalog_items.retail_price and ignores any customer assignment prices', async () => {
    const admin = fakeAdmin({
      items: [rope, fuel],
      assignments: [{ catalog_item_id: 'item-cr-001', price: 1.23 }],
    })
    const categories = await loadRetailCatalog(admin)
    expect(categories.map((c) => c.slug)).toEqual(['rope-climbing', 'maintenance'])
    expect(categories[0].items[0].price).toBe(189.99)
    expect(categories[1].items[0].price).toBe(0)
  })

  it('falls back to the max assigned list price only when retail_price is not in the schema yet', async () => {
    const admin = fakeAdmin({
      retailPriceMissing: true,
      items: [{ ...rope, retail_price: undefined }, { ...fuel, retail_price: undefined }],
      assignments: [
        { catalog_item_id: 'item-cr-001', price: 189.99 },
        { catalog_item_id: 'item-cr-001', price: 150 },
        { catalog_item_id: 'item-mt-043', price: 0 },
      ],
    })
    const map = await loadRetailCatalogMap(admin)
    expect(map.get('CR-001')?.price).toBe(189.99)
    expect(map.get('MT-043')?.price).toBe(0)
  })

  it('never includes a cost/dealer/margin/supplier/customer key', async () => {
    const admin = fakeAdmin({ items: [rope] })
    const json = JSON.stringify(await loadRetailCatalog(admin)).toLowerCase()
    expect(json).not.toMatch(/cost|dealer|margin|supplier|customer_id/)
  })

  it('quote-on-request lines stay out of the numeric subtotal', () => {
    expect(retailSubtotal([{ price: 10, qty: 2 }, { price: 0, qty: 5 }])).toBe(20)
  })
})
