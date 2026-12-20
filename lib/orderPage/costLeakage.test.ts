import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { toOrderPageCategories } from './toOrderPageCategories'
import type { CustomerCatalogCategory } from './catalogForCustomer'

const REPO_ROOT = join(__dirname, '..', '..')

function read(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), 'utf8')
}

describe('order sheet cost leakage guards', () => {
  it('customer catalog loader still never selects a cost/dealer/margin/supplier column', () => {
    const source = read('lib/orderPage/catalogForCustomer.ts')
    const select = source.match(/\.select\(\s*'([^']+)'/)
    expect(select).toBeTruthy()
    expect(select![1].toLowerCase()).not.toMatch(/cost|dealer|margin|supplier/)
    expect(source).not.toMatch(/\.from\('catalog_item_costs'\)/)
  })

  it('public link page loads costs only inside an isAdmin branch', () => {
    const source = read('app/order/[segment]/page.tsx')
    expect(source).toMatch(/getSessionInfo/)
    expect(source).toMatch(/if \(isAdmin\)/)
    const pageBody = source.slice(source.indexOf('export default async function OrderLinkPage'))
    const adminBlock = pageBody.slice(pageBody.indexOf('if (isAdmin)'))
    expect(adminBlock).toMatch(/loadCatalogCostsBySku/)
    const beforeAdmin = pageBody.slice(0, pageBody.indexOf('if (isAdmin)'))
    expect(beforeAdmin).not.toMatch(/loadCatalogCostsBySku/)
    expect(source).toMatch(/adminView=\{adminView\}/)
  })

  it('authenticated /order page loads costs only for an admin session', () => {
    const source = read('app/order/page.tsx')
    expect(source).toMatch(/isAdmin/)
    expect(source).toMatch(/loadCatalogCostsBySku/)
    expect(source).toMatch(/if \(isAdmin\)/)
  })

  it('customer-facing category mapping never copies a cost field', () => {
    const categories: CustomerCatalogCategory[] = [
      {
        slug: 'bars-chains',
        name: 'Bars & Chains',
        sortOrder: 1,
        items: [
          {
            catalogItemId: 'item-1',
            sku: 'CH-001',
            name: 'Chain',
            subcategory: null,
            specs: null,
            notes: null,
            price: 13.2,
            imageUrl: null,
            sortOrder: 1,
            categoryId: 'cat-1',
          },
        ],
      },
    ]
    const json = JSON.stringify(toOrderPageCategories(categories)).toLowerCase()
    expect(json).not.toMatch(/cost|dealer|margin|supplier/)
  })

  it('the new costs migration enables admin-only RLS and never grants anon', () => {
    const migration = read('supabase/migrations/20261220040000_catalog_item_costs.sql')
    expect(migration).toMatch(/alter table public\.catalog_item_costs enable row level security/)
    expect(migration).toMatch(/using \(is_admin\(\)\)/)
    expect(migration).not.toMatch(/grant [^;]*to anon/i)
  })
})
