import { describe, it, expect, vi } from 'vitest'
import { loadCatalogCostsBySku } from './catalogCosts'

function fakeAdmin(opts: {
  catalogCosts?: { cost: number; catalog_items: { sku: string } }[]
  catalogCostsError?: { message: string } | null
  parts?: { sku: string; cost: number | null }[]
  rotary?: { sku: string; cost: number | null }[]
}) {
  return {
    from: vi.fn((table: string) => {
      const chain = {
        select: vi.fn(() => chain),
        in: vi.fn(() => chain),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (table === 'catalog_item_costs') {
            return Promise.resolve({
              data: opts.catalogCostsError ? null : opts.catalogCosts || [],
              error: opts.catalogCostsError || null,
            }).then(resolve)
          }
          if (table === 'parts_catalog') {
            return Promise.resolve({ data: opts.parts || [], error: null }).then(resolve)
          }
          if (table === 'rotary_parts') {
            return Promise.resolve({ data: opts.rotary || [], error: null }).then(resolve)
          }
          return Promise.resolve({ data: [], error: null }).then(resolve)
        },
      }
      return chain
    }),
  } as never
}

describe('loadCatalogCostsBySku', () => {
  it('returns stored catalog costs keyed by sku', async () => {
    const admin = fakeAdmin({
      catalogCosts: [{ cost: 8.5, catalog_items: { sku: 'CH-001' } }],
    })
    await expect(loadCatalogCostsBySku(admin, ['CH-001', 'CH-002'])).resolves.toEqual({ 'CH-001': 8.5 })
  })

  it('degrades to an empty map when the costs table is missing', async () => {
    const admin = fakeAdmin({ catalogCostsError: { message: 'relation does not exist' } })
    await expect(loadCatalogCostsBySku(admin, ['CH-001'])).resolves.toEqual({})
  })

  it('falls back to parts_catalog / rotary_parts cost when catalog cost is absent', async () => {
    const admin = fakeAdmin({
      catalogCosts: [],
      parts: [{ sku: '1123-640-2001', cost: 11.25 }],
      rotary: [{ sku: '9212114', cost: 9 }],
    })
    await expect(loadCatalogCostsBySku(admin, ['1123-640-2001', '9212114', 'CH-001'])).resolves.toEqual({
      '1123-640-2001': 11.25,
      '9212114': 9,
    })
  })
})
