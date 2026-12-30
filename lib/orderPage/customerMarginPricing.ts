import type { createAdminClient } from '@/lib/supabase/admin'
import {
  loadCustomerCatalog,
  type CustomerCatalogCategory,
  type CustomerCatalogItem,
} from './catalogForCustomer'
import { computeCustomerItemPrice } from './marginPricing'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type CatalogCostLookup = {
  dealerCost: number | null
  listPrice: number | null
}

type CostRow = {
  cost?: number | string | null
  dealer_cost?: number | string | null
  list_price?: number | string | null
  catalog_items: { id: string; sku: string } | { id: string; sku: string }[] | null
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function firstJoin<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null
  return Array.isArray(value) ? value[0] ?? null : value
}

// Best-effort: missing tables/columns (migration not applied yet) mean
// "no margin / no cost on file", never a thrown catalog load.
export async function loadCustomerMinMarginPct(
  admin: AdminClient,
  customerId: string,
  linkId?: string | null
): Promise<number | null> {
  if (linkId) {
    const { data: link, error: linkError } = await admin
      .from('order_page_links')
      .select('min_margin_pct')
      .eq('id', linkId)
      .maybeSingle()
    if (!linkError) {
      const linkMargin = toNumber(link?.min_margin_pct)
      if (linkMargin != null) return linkMargin
    }
  }

  const { data: sheet, error: sheetError } = await admin
    .from('customer_order_sheets')
    .select('min_margin_pct')
    .eq('customer_id', customerId)
    .maybeSingle()
  if (!sheetError) {
    const sheetMargin = toNumber(sheet?.min_margin_pct)
    if (sheetMargin != null) return sheetMargin
  }

  const { data: links, error: linksError } = await admin
    .from('order_page_links')
    .select('min_margin_pct')
    .eq('customer_id', customerId)
    .is('revoked_at', null)
  if (linksError) return null
  for (const row of links || []) {
    const margin = toNumber(row.min_margin_pct)
    if (margin != null) return margin
  }
  return null
}

export async function loadCatalogCostsByItemId(
  admin: AdminClient,
  catalogItemIds: string[]
): Promise<Map<string, CatalogCostLookup>> {
  const costs = new Map<string, CatalogCostLookup>()
  const ids = Array.from(new Set(catalogItemIds.filter(Boolean)))
  if (ids.length === 0) return costs

  const { data, error } = await admin
    .from('catalog_item_costs')
    .select('cost, dealer_cost, list_price, catalog_items!inner(id, sku)')
    .in('catalog_item_id', ids)

  if (error) {
    // Older PR #141 schema has `cost` only - retry without the new columns
    // so a partial apply still prices from dealer cost when present.
    const fallback = await admin
      .from('catalog_item_costs')
      .select('cost, catalog_items!inner(id, sku)')
      .in('catalog_item_id', ids)
    if (fallback.error) return costs
    for (const row of (fallback.data || []) as CostRow[]) {
      const item = firstJoin(row.catalog_items)
      if (!item?.id) continue
      costs.set(item.id, { dealerCost: toNumber(row.cost), listPrice: null })
    }
    return costs
  }

  for (const row of (data || []) as CostRow[]) {
    const item = firstJoin(row.catalog_items)
    if (!item?.id) continue
    costs.set(item.id, {
      dealerCost: toNumber(row.dealer_cost) ?? toNumber(row.cost),
      listPrice: toNumber(row.list_price),
    })
  }
  return costs
}

async function loadPriceOverrides(
  admin: AdminClient,
  customerId: string
): Promise<Map<string, boolean>> {
  const overrides = new Map<string, boolean>()
  const { data, error } = await admin
    .from('customer_catalog_items')
    .select('catalog_item_id, price_override')
    .eq('customer_id', customerId)
  if (error) return overrides
  for (const row of data || []) {
    if (row.price_override) overrides.set(row.catalog_item_id, true)
  }
  return overrides
}

function repriceCategory(
  category: CustomerCatalogCategory,
  minMarginPct: number | null,
  costs: Map<string, CatalogCostLookup>,
  overrides: Map<string, boolean>
): CustomerCatalogCategory {
  return {
    ...category,
    items: category.items.map((item) => {
      const cost = costs.get(item.catalogItemId)
      const price = computeCustomerItemPrice({
        catalogPrice: item.price,
        dealerCost: cost?.dealerCost ?? null,
        listPrice: cost?.listPrice ?? null,
        minMarginPct,
        categorySlug: category.slug,
        name: item.name,
        subcategory: item.subcategory,
        notes: item.notes,
        specs: item.specs,
        priceOverride: overrides.get(item.catalogItemId) === true,
      })
      // Return the same public shape loadCustomerCatalog already uses.
      // Cost, list price, and margin stay in this server function only.
      const publicItem: CustomerCatalogItem = {
        catalogItemId: item.catalogItemId,
        sku: item.sku,
        name: item.name,
        subcategory: item.subcategory,
        specs: item.specs,
        notes: item.notes,
        price,
        imageUrl: item.imageUrl,
        sortOrder: item.sortOrder,
        categoryId: item.categoryId,
      }
      return publicItem
    }),
  }
}

// Customer-facing catalog with min-margin prices applied. The returned
// objects contain only the same retail fields loadCustomerCatalog already
// exposed - never dealer_cost, list_price, or min_margin_pct.
export async function loadPricedCustomerCatalog(
  admin: AdminClient,
  customerId: string,
  options?: { linkId?: string | null }
): Promise<CustomerCatalogCategory[]> {
  const categories = await loadCustomerCatalog(admin, customerId)
  const minMarginPct = await loadCustomerMinMarginPct(admin, customerId, options?.linkId)
  if (minMarginPct == null) return categories

  const itemIds = categories.flatMap((category) => category.items.map((item) => item.catalogItemId))
  const [costs, overrides] = await Promise.all([
    loadCatalogCostsByItemId(admin, itemIds),
    loadPriceOverrides(admin, customerId),
  ])

  return categories.map((category) => repriceCategory(category, minMarginPct, costs, overrides))
}

export async function loadPricedCustomerCatalogMap(
  admin: AdminClient,
  customerId: string,
  options?: { linkId?: string | null }
): Promise<Map<string, CustomerCatalogItem>> {
  const categories = await loadPricedCustomerCatalog(admin, customerId, options)
  const map = new Map<string, CustomerCatalogItem>()
  for (const cat of categories) for (const item of cat.items) map.set(item.sku, item)
  return map
}
