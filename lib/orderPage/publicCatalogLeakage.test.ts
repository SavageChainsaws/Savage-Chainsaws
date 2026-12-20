import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const REPO_ROOT = join(__dirname, '..', '..')

const PUBLIC_CATALOG_FILES = [
  'app/catalog/page.tsx',
  'lib/orderPage/retailCatalog.ts',
  'app/actions/publicCatalogSubmit.ts',
  'app/components/OrderPageClient.tsx',
]

describe('public retail catalog never leaks supplier or cost data', () => {
  it.each(PUBLIC_CATALOG_FILES)('%s never selects or renders cost/dealer/margin/supplier fields', (relativePath) => {
    const content = readFileSync(join(REPO_ROOT, relativePath), 'utf8')
    expect(content).not.toMatch(/dealer_cost|supplier_sku|supplier_name|parts_catalog|rotary_parts/i)
    expect(content).not.toMatch(/\.select\([^)]*\*/)
  })

  it('the public catalog page never reads a price from searchParams or query input', () => {
    const content = readFileSync(join(REPO_ROOT, 'app/catalog/page.tsx'), 'utf8')
    expect(content).not.toMatch(/searchParams/)
    expect(content).toMatch(/loadRetailCatalog/)
  })

  it('the public catalog page never loads admin costs or attaches adminView', () => {
    const page = readFileSync(join(REPO_ROOT, 'app/catalog/page.tsx'), 'utf8')
    const loader = readFileSync(join(REPO_ROOT, 'lib/orderPage/retailCatalog.ts'), 'utf8')
    expect(page).not.toMatch(/catalog_item_costs|loadCatalogCostsBySku|adminView|getSessionInfo/)
    expect(loader).not.toMatch(/catalog_item_costs|loadCatalogCostsBySku/)
    expect(page).not.toMatch(/adminView=/)
  })

  it('the public catalog page never shows the upgrades callout, which names a supplier', () => {
    const page = readFileSync(join(REPO_ROOT, 'app/catalog/page.tsx'), 'utf8')
    expect(page).not.toMatch(/upgradesHref|UpgradesCalloutBanner|westcoast/i)
  })

  it('the public submit action recomputes prices from the retail catalog map, never from the browser payload', () => {
    const content = readFileSync(join(REPO_ROOT, 'app/actions/publicCatalogSubmit.ts'), 'utf8')
    expect(content).toMatch(/loadRetailCatalogMap/)
    expect(content).not.toMatch(/rawLine\?\.price|input\.lines.*price/)
    expect(content).toMatch(/catalogItem\.price/)
  })
})
