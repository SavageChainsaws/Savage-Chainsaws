import type { createAdminClient } from '@/lib/supabase/admin'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type CustomerCatalogItem = {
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

export type CustomerCatalogCategory = {
  slug: string
  name: string
  sortOrder: number
  items: CustomerCatalogItem[]
}

type JoinedRow = {
  price: number
  catalog_items:
    | {
        id: string
        sku: string
        name: string
        subcategory: string | null
        specs: string | null
        notes: string | null
        image_url: string | null
        sort_order: number | null
        category_id: string
        catalog_categories: { slug: string; name: string; sort_order: number } | { slug: string; name: string; sort_order: number }[] | null
      }
    | {
        id: string
        sku: string
        name: string
        subcategory: string | null
        specs: string | null
        notes: string | null
        image_url: string | null
        sort_order: number | null
        category_id: string
        catalog_categories: { slug: string; name: string; sort_order: number } | { slug: string; name: string; sort_order: number }[] | null
      }[]
    | null
}

// The ONE query every customer-facing surface (link page, order-user page,
// portal page, and the submit route's own server-side price recompute)
// uses to read a customer's catalog - narrow column whitelist (4.2 of the
// spec: never select *, never a cost/dealer/margin/supplier column;
// dealer cost lives only in the admin-only catalog_item_costs table and
// is never joined here), scoped to
// exactly one customer_id, and both the per-customer row AND the master
// item AND its category must all be active for an item to appear. Hidden
// categories (no active items for this customer) are simply absent from
// the result, not returned empty - a category name must never leak that
// other customers have items in it.
export async function loadCustomerCatalog(admin: AdminClient, customerId: string): Promise<CustomerCatalogCategory[]> {
  const { data } = await admin
    .from('customer_catalog_items')
    .select(
      'price, catalog_items!inner(id, sku, name, subcategory, specs, notes, image_url, sort_order, active, category_id, catalog_categories!inner(slug, name, sort_order, active))'
    )
    .eq('customer_id', customerId)
    .eq('active', true)
    .eq('catalog_items.active', true)
    .eq('catalog_items.catalog_categories.active', true)

  const byCategory = new Map<string, CustomerCatalogCategory>()
  for (const row of (data || []) as JoinedRow[]) {
    const item = Array.isArray(row.catalog_items) ? row.catalog_items[0] : row.catalog_items
    if (!item) continue
    const cat = Array.isArray(item.catalog_categories) ? item.catalog_categories[0] : item.catalog_categories
    if (!cat) continue
    if (!byCategory.has(cat.slug)) byCategory.set(cat.slug, { slug: cat.slug, name: cat.name, sortOrder: cat.sort_order, items: [] })
    byCategory.get(cat.slug)!.items.push({
      catalogItemId: item.id,
      sku: item.sku,
      name: item.name,
      subcategory: item.subcategory,
      specs: item.specs,
      notes: item.notes,
      price: row.price,
      imageUrl: item.image_url,
      sortOrder: item.sort_order,
      categoryId: item.category_id,
    })
  }

  return Array.from(byCategory.values())
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((cat) => ({ ...cat, items: cat.items.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)) }))
}

// Flat sku -> item lookup built from the same query, for the submit
// route's server-side price recompute - never trust a price, name, or
// item id the browser sends; this is the only source of truth for what a
// given customer can currently buy and at what price.
export async function loadCustomerCatalogMap(admin: AdminClient, customerId: string): Promise<Map<string, CustomerCatalogItem>> {
  const categories = await loadCustomerCatalog(admin, customerId)
  const map = new Map<string, CustomerCatalogItem>()
  for (const cat of categories) for (const item of cat.items) map.set(item.sku, item)
  return map
}
