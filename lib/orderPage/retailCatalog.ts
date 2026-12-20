import type { createAdminClient } from '@/lib/supabase/admin'
import { isQuoteOnRequestPrice } from './quotePrice'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type RetailCatalogItem = {
  catalogItemId: string
  sku: string
  name: string
  subcategory: string | null
  specs: string | null
  notes: string | null
  price: number
  imageUrl: string | null
  sortOrder: number | null
  categoryId: string
}

export type RetailCatalogCategory = {
  slug: string
  name: string
  sortOrder: number
  items: RetailCatalogItem[]
}

type CategoryJoin = { slug: string; name: string; sort_order: number; active?: boolean }

type MasterRow = {
  id: string
  sku: string
  name: string
  subcategory: string | null
  specs: string | null
  notes: string | null
  image_url: string | null
  sort_order: number | null
  category_id: string
  retail_price?: number | string | null
  catalog_categories: CategoryJoin | CategoryJoin[] | null
}

const MASTER_COLUMNS =
  'id, sku, name, subcategory, specs, notes, image_url, sort_order, active, category_id, catalog_categories!inner(slug, name, sort_order, active)'

function isMissingRetailPriceColumn(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false
  const message = (error.message || '').toLowerCase()
  return error.code === 'PGRST204' || message.includes('retail_price')
}

function categoryOf(row: MasterRow): CategoryJoin | null {
  return Array.isArray(row.catalog_categories) ? row.catalog_categories[0] ?? null : row.catalog_categories
}

function toPrice(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

// Until the retail_price column exists, the public catalog still has to
// show a list price. Derive it from assigned customer prices WITHOUT
// reading customer_id, and take the max so a later custom discount can
// never pull the public price down. After the migration, this path is
// unused: catalog_items.retail_price is the only source.
async function loadFallbackListPrices(admin: AdminClient): Promise<Map<string, number>> {
  const { data } = await admin.from('customer_catalog_items').select('catalog_item_id, price')
  const maxByItem = new Map<string, number>()
  for (const row of (data || []) as { catalog_item_id: string; price: number | string }[]) {
    const price = toPrice(row.price)
    if (price == null) continue
    const current = maxByItem.get(row.catalog_item_id)
    if (current == null || price > current) maxByItem.set(row.catalog_item_id, price)
  }
  return maxByItem
}

function groupRows(rows: MasterRow[], priceFor: (row: MasterRow) => number | null): RetailCatalogCategory[] {
  const byCategory = new Map<string, RetailCatalogCategory>()
  for (const row of rows) {
    const cat = categoryOf(row)
    if (!cat) continue
    const price = priceFor(row)
    // Unpriced items with no quote notes still appear as quote-on-request
    // rather than $0.00, so a missing list price cannot look free.
    const resolved = price == null ? 0 : price
    if (!byCategory.has(cat.slug)) {
      byCategory.set(cat.slug, { slug: cat.slug, name: cat.name, sortOrder: cat.sort_order, items: [] })
    }
    byCategory.get(cat.slug)!.items.push({
      catalogItemId: row.id,
      sku: row.sku,
      name: row.name,
      subcategory: row.subcategory,
      specs: row.specs,
      notes: row.notes,
      price: resolved,
      imageUrl: row.image_url,
      sortOrder: row.sort_order,
      categoryId: row.category_id,
    })
  }

  return Array.from(byCategory.values())
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((cat) => ({ ...cat, items: cat.items.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)) }))
}

// Public /catalog loader. Narrow column whitelist, active master items
// and active categories only, never a customer_id / cost / dealer /
// margin / supplier field. Query params and client input never affect
// the returned prices.
export async function loadRetailCatalog(admin: AdminClient): Promise<RetailCatalogCategory[]> {
  const withRetail = await admin
    .from('catalog_items')
    .select(`${MASTER_COLUMNS}, retail_price`)
    .eq('active', true)
    .eq('catalog_categories.active', true)

  if (!withRetail.error) {
    return groupRows((withRetail.data || []) as MasterRow[], (row) => toPrice(row.retail_price))
  }

  if (!isMissingRetailPriceColumn(withRetail.error)) {
    return []
  }

  const fallback = await admin
    .from('catalog_items')
    .select(MASTER_COLUMNS)
    .eq('active', true)
    .eq('catalog_categories.active', true)
  if (fallback.error) return []

  const listPrices = await loadFallbackListPrices(admin)
  return groupRows((fallback.data || []) as MasterRow[], (row) => listPrices.get(row.id) ?? null)
}

export async function loadRetailCatalogMap(admin: AdminClient): Promise<Map<string, RetailCatalogItem>> {
  const categories = await loadRetailCatalog(admin)
  const map = new Map<string, RetailCatalogItem>()
  for (const cat of categories) for (const item of cat.items) map.set(item.sku, item)
  return map
}

export function retailSubtotal(lines: { price: number; qty: number }[]): number {
  return lines.reduce((sum, line) => sum + (isQuoteOnRequestPrice(line.price) ? 0 : line.price * line.qty), 0)
}
