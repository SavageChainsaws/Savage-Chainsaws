import type { createAdminClient } from '@/lib/supabase/admin'
import type { DuplicateCandidate, ItemHistory, CategoryHistory } from './anomaly'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type AnomalyHistory = {
  itemHistories: ItemHistory[]
  categoryHistories: CategoryHistory[]
  priorSubtotals: number[]
  duplicateCandidates: DuplicateCandidate[]
}

type PriorOrderRow = {
  request_number: string
  submission_id: string
  submitted_at: string
  est_subtotal: number | null
  order_request_items: { sku: string; qty: number; catalog_item_id: string | null }[] | null
}

const HISTORY_LOOKBACK_ORDERS = 50

// All of this customer's own history, scoped by customer_id, never a
// cross-customer query - the anomaly rules themselves (lib/orderPage/
// anomaly.ts) are pure and have no concept of "customer" at all; this is
// the one place that draws the isolation boundary before handing them
// data. Capped at the last 50 orders - plenty of signal for a shop this
// size, and keeps this one query cheap no matter how long a customer has
// been ordering.
export async function loadAnomalyHistory(
  admin: AdminClient,
  customerId: string,
  currentCategoryIdBySku: Map<string, string>,
  excludeOrderId?: string
): Promise<AnomalyHistory> {
  // History is this customer's own prior orders only, excluding declined
  // ones (spec 7.2: "excluding ... declined orders") and excluding the
  // order being checked itself - the check runs AFTER the row is saved
  // (so it can never delay or risk the submission), which means the very
  // order being evaluated is already in this table by the time this runs.
  let query = admin
    .from('order_requests')
    .select('request_number, submission_id, submitted_at, est_subtotal, order_request_items(sku, qty, catalog_item_id)')
    .eq('customer_id', customerId)
    .neq('status', 'declined')
    .order('submitted_at', { ascending: false })
    .limit(HISTORY_LOOKBACK_ORDERS)
  if (excludeOrderId) query = query.neq('id', excludeOrderId)
  const { data } = await query

  const priorOrders = (data || []) as PriorOrderRow[]

  const itemHistories = new Map<string, number[]>()
  const duplicateCandidates: DuplicateCandidate[] = []
  const priorSubtotals: number[] = []
  const catalogItemIdsSeen = new Set<string>()

  for (const order of priorOrders) {
    priorSubtotals.push(Number(order.est_subtotal) || 0)
    const items = order.order_request_items || []
    duplicateCandidates.push({
      requestNumber: order.request_number,
      submissionId: order.submission_id,
      submittedAt: order.submitted_at,
      lines: items.map((i) => ({ sku: i.sku, qty: Number(i.qty) || 0 })),
    })
    for (const line of items) {
      if (!itemHistories.has(line.sku)) itemHistories.set(line.sku, [])
      itemHistories.get(line.sku)!.push(Number(line.qty) || 0)
      if (line.catalog_item_id) catalogItemIdsSeen.add(line.catalog_item_id)
    }
  }

  // Category history (for the first-order-in-a-category fallback, spec
  // 7.2) needs each historical line's category, which order_request_items
  // doesn't store directly - only catalog_item_id. Resolve just the items
  // actually seen in this customer's history to their category_id, then
  // bucket quantities by category - but only for categories the CURRENT
  // order is actually in, since that's all the caller will ever ask for.
  const categoryHistoriesByCategoryId = new Map<string, number[]>()
  const relevantCategoryIds = new Set(currentCategoryIdBySku.values())
  if (catalogItemIdsSeen.size > 0 && relevantCategoryIds.size > 0) {
    const { data: catalogItems } = await admin
      .from('catalog_items')
      .select('id, category_id')
      .in('id', Array.from(catalogItemIdsSeen))
    const categoryIdByCatalogItemId = new Map((catalogItems || []).map((c: { id: string; category_id: string }) => [c.id, c.category_id]))

    for (const order of priorOrders) {
      for (const line of order.order_request_items || []) {
        if (!line.catalog_item_id) continue
        const categoryId = categoryIdByCatalogItemId.get(line.catalog_item_id)
        if (!categoryId || !relevantCategoryIds.has(categoryId)) continue
        if (!categoryHistoriesByCategoryId.has(categoryId)) categoryHistoriesByCategoryId.set(categoryId, [])
        categoryHistoriesByCategoryId.get(categoryId)!.push(Number(line.qty) || 0)
      }
    }
  }

  return {
    itemHistories: Array.from(itemHistories.entries()).map(([sku, quantities]) => ({ sku, quantities })),
    categoryHistories: Array.from(categoryHistoriesByCategoryId.entries()).map(([categoryId, quantities]) => ({ categoryId, quantities })),
    priorSubtotals,
    duplicateCandidates,
  }
}
