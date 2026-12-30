import type { createAdminClient } from '@/lib/supabase/admin'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

type CostJoinRow = {
  cost?: number | string | null
  dealer_cost?: number | string | null
  catalog_items: { sku: string } | { sku: string }[] | null
}

function toCost(value: number | string | null | undefined): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

// Admin-only. Callers MUST already have verified getSessionInfo().isAdmin
// before invoking this - the service-role client bypasses RLS, so this
// function itself is not an auth gate. Returns sku -> cost for every
// matching row. A missing catalog_item_costs table (migration not yet
// applied) degrades to "no stored catalog costs" rather than throwing.
//
// Fallback: if a catalog SKU happens to match parts_catalog or
// rotary_parts, use that dealer cost. Catalog SKUs are Savage's own
// internal codes today, so this fallback currently matches nothing; it
// exists so a future STIHL/Rotary SKU on the order sheet still picks up
// cost without a second data-entry step.
export async function loadCatalogCostsBySku(admin: AdminClient, skus: string[]): Promise<Record<string, number>> {
  const costs: Record<string, number> = {}
  const uniqueSkus = Array.from(new Set(skus.filter(Boolean)))
  if (uniqueSkus.length === 0) return costs

  const primary = await admin
    .from('catalog_item_costs')
    .select('cost, dealer_cost, catalog_items!inner(sku)')
    .in('catalog_items.sku', uniqueSkus)

  const costResult = primary.error
    ? await admin.from('catalog_item_costs').select('cost, catalog_items!inner(sku)').in('catalog_items.sku', uniqueSkus)
    : primary

  if (!costResult.error) {
    for (const row of (costResult.data || []) as CostJoinRow[]) {
      const item = Array.isArray(row.catalog_items) ? row.catalog_items[0] : row.catalog_items
      if (!item?.sku) continue
      const cost = toCost(row.dealer_cost) ?? toCost(row.cost)
      if (cost != null) costs[item.sku] = cost
    }
  }

  const missing = uniqueSkus.filter((sku) => costs[sku] == null)
  if (missing.length === 0) return costs

  const { data: parts } = await admin.from('parts_catalog').select('sku, cost').in('sku', missing)
  for (const part of parts || []) {
    if (part.cost == null || costs[part.sku] != null) continue
    const cost = Number(part.cost)
    if (Number.isFinite(cost)) costs[part.sku] = cost
  }

  const stillMissing = uniqueSkus.filter((sku) => costs[sku] == null)
  if (stillMissing.length === 0) return costs

  const { data: rotary } = await admin.from('rotary_parts').select('sku, cost').in('sku', stillMissing)
  for (const part of rotary || []) {
    if (part.cost == null || costs[part.sku] != null) continue
    const cost = Number(part.cost)
    if (Number.isFinite(cost)) costs[part.sku] = cost
  }

  return costs
}

export async function loadCustomersWithCatalogs(
  admin: AdminClient
): Promise<{ id: string; name: string }[]> {
  const { data: assignments } = await admin.from('customer_catalog_items').select('customer_id').eq('active', true)
  const ids = Array.from(new Set((assignments || []).map((row: { customer_id: string }) => row.customer_id)))
  if (ids.length === 0) return []

  const { data: customers } = await admin.from('customers').select('id, name').in('id', ids).order('name')
  return (customers || []).map((c: { id: string; name: string }) => ({ id: c.id, name: c.name }))
}
