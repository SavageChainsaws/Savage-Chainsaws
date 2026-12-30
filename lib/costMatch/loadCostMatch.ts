import type { createAdminClient } from '@/lib/supabase/admin'
import suggestions from './suggestions.json'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type CostMatchCandidate = {
  rotarySku: string
  description: string | null
  cost: number | null
  list: number | null
}

export type CostMatchItem = {
  catalogItemId: string
  sku: string
  name: string
  specs: string | null
  imageUrl: string | null
  retail: number | null
  candidates: CostMatchCandidate[]
}

// Admin-only. Callers MUST verify getSessionInfo().isAdmin first: this
// uses the service-role client and returns dealer costs and supplier part
// numbers, which must never reach a customer-facing page.
//
// Lists every active catalog item that still has no row in
// catalog_item_costs, so an item drops off the list the moment its cost
// is saved. Candidate supplier parts come from suggestions.json (a
// matching pass over the supplier catalog, part numbers only, no prices);
// their cost and list price are read live from rotary_parts.
export async function loadCostMatchItems(admin: AdminClient): Promise<CostMatchItem[]> {
  const [{ data: items, error: itemsError }, { data: costed, error: costedError }] = await Promise.all([
    admin.from('catalog_items').select('id, sku, name, specs, image_url').eq('active', true).order('sku'),
    admin.from('catalog_item_costs').select('catalog_item_id'),
  ])
  if (itemsError) throw new Error(`catalog_items: ${itemsError.message}`)
  if (costedError) throw new Error(`catalog_item_costs: ${costedError.message}`)

  const costedIds = new Set((costed || []).map((r: { catalog_item_id: string }) => r.catalog_item_id))
  const missing = (items || []).filter((i: { id: string }) => !costedIds.has(i.id)) as {
    id: string
    sku: string
    name: string
    specs: string | null
    image_url: string | null
  }[]
  if (missing.length === 0) return []

  const { data: prices, error: pricesError } = await admin
    .from('customer_catalog_items')
    .select('catalog_item_id, price')
    .eq('active', true)
    .in(
      'catalog_item_id',
      missing.map((i) => i.id)
    )
  if (pricesError) throw new Error(`customer_catalog_items: ${pricesError.message}`)
  const retailById = new Map<string, number>()
  for (const row of (prices || []) as { catalog_item_id: string; price: number }[]) {
    const price = Number(row.price)
    if (!Number.isFinite(price)) continue
    retailById.set(row.catalog_item_id, Math.max(retailById.get(row.catalog_item_id) ?? 0, price))
  }

  const suggestionMap = suggestions as Record<string, string[]>
  const rotarySkus = Array.from(new Set(missing.flatMap((i) => suggestionMap[i.sku] || [])))
  const partsBySku = new Map<string, { description: string | null; cost: number | null; retail_price: number | null }>()
  if (rotarySkus.length > 0) {
    const { data: parts, error: partsError } = await admin
      .from('rotary_parts')
      .select('sku, description, cost, retail_price')
      .in('sku', rotarySkus)
    if (partsError) throw new Error(`rotary_parts: ${partsError.message}`)
    for (const p of parts || []) partsBySku.set(p.sku, p)
  }

  return missing.map((i) => ({
    catalogItemId: i.id,
    sku: i.sku,
    name: i.name,
    specs: i.specs,
    imageUrl: i.image_url,
    retail: retailById.get(i.id) ?? null,
    candidates: (suggestionMap[i.sku] || []).map((rotarySku) => {
      const p = partsBySku.get(rotarySku)
      return {
        rotarySku,
        description: p?.description ?? null,
        cost: p?.cost == null ? null : Number(p.cost),
        list: p?.retail_price == null ? null : Number(p.retail_price),
      }
    }),
  }))
}

// Parses an admin-entered dealer cost. Returns null for anything that is
// not a plain non-negative dollar amount under $100,000.
export function parseCost(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/^\$/, '').replace(/,/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null
  const value = Number(cleaned)
  if (!Number.isFinite(value) || value < 0 || value >= 100000) return null
  return Math.round(value * 100) / 100
}
