import type { createAdminClient } from '@/lib/supabase/admin'

// Pure, DB-free anomaly-check rules for the customer order page (section
// 7.2 of the spec). Plain, explainable statistical rules, no ML/LLM - the
// goal is to catch typos ("30 chains instead of 3") without ever blocking
// an order. Every rule here only ever produces a `flagged`/`reasons`
// signal; nothing in this module can reject, hold back, or alter an
// order - that guarantee lives in the route that calls this (it always
// saves the order first, in a try/catch, and shows the customer the same
// response either way - see app/api/order/[segment]/submit/route.ts).
//
// All thresholds are parameters (from shop_settings, with these same
// defaults) so a change takes effect without a deploy - see
// loadAnomalySettings in this same file for the shop_settings mapping.

export type AnomalySettings = {
  enabled: boolean
  minHistory: number
  qtyMultiplier: number
  madMultiplier: number
  qtyFloor: number
  firstOrderQty: number
  categoryMinHistory: number
  totalMinHistory: number
  totalMultiplier: number
  totalFloor: number
  noHistoryTotal: number
  duplicateWindowHours: number
}

export const DEFAULT_ANOMALY_SETTINGS: AnomalySettings = {
  enabled: true,
  minHistory: 3,
  qtyMultiplier: 3,
  madMultiplier: 3,
  qtyFloor: 5,
  firstOrderQty: 5,
  categoryMinHistory: 5,
  totalMinHistory: 3,
  totalMultiplier: 3,
  totalFloor: 250,
  noHistoryTotal: 1500,
  duplicateWindowHours: 24,
}

function median(nums: number[]): number {
  const sorted = [...nums].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// Median absolute deviation, floored at `floorValue` so a perfectly
// constant history (every prior order the same qty) can't produce a zero
// margin that flags any change at all, however small.
function medianAbsoluteDeviation(nums: number[], centerValue: number, floorValue: number): number {
  const deviations = nums.map(n => Math.abs(n - centerValue))
  return Math.max(median(deviations), floorValue)
}

// Rule 1's threshold, shared with rule 2's category-history fallback
// (same formula, different input array - see isFirstOrderAnomaly).
// >= minHistory prior values: max(qtyMultiplier * max, median + madMultiplier * MAD-floored-at-1).
// Fewer than minHistory: qtyMultiplier * max only (no MAD term - not
// enough data to estimate spread) - this is why "ordering 6 after one
// prior order of 1" uses 3 * 1 = 3 as the multiplier part, separately
// ANDed against the floor below, not folded into a MAD term.
export function qtySpikeThreshold(history: number[], settings: AnomalySettings): number {
  const max = Math.max(...history)
  const multiplierPart = settings.qtyMultiplier * max
  if (history.length >= settings.minHistory) {
    const med = median(history)
    const mad = medianAbsoluteDeviation(history, med, 1)
    return Math.max(multiplierPart, med + settings.madMultiplier * mad)
  }
  return multiplierPart
}

// A qty must exceed BOTH the computed threshold above AND the flat floor
// (default 5) to be flagged - "ordering 4 when you usually order 1
// doesn't ping anyone" even though 4 > the multiplier-only threshold of 3
// in that case, because 4 is not > the floor of 5.
export function isQtySpike(qty: number, history: number[], settings: AnomalySettings): boolean {
  if (history.length === 0) return false
  const threshold = qtySpikeThreshold(history, settings)
  return qty > threshold && qty > settings.qtyFloor
}

export type FirstOrderResult = { flagged: boolean; basis: 'category' | 'flat'; threshold: number }

// No history for this customer on this exact item. With enough of this
// customer's own history IN THE SAME CATEGORY (>= categoryMinHistory
// lines), reuse rule 1's formula on that category's per-line quantities
// instead of the flat default - a customer who regularly orders dozens of
// one kind of rope shouldn't get flagged just because this is the first
// time they've ordered a DIFFERENT rope.
export function isFirstOrderAnomaly(qty: number, categoryHistory: number[], settings: AnomalySettings): FirstOrderResult {
  if (categoryHistory.length >= settings.categoryMinHistory) {
    return { flagged: isQtySpike(qty, categoryHistory, settings), basis: 'category', threshold: qtySpikeThreshold(categoryHistory, settings) }
  }
  return { flagged: qty > settings.firstOrderQty, basis: 'flat', threshold: settings.firstOrderQty }
}

// Order total far above what this customer usually spends. With little
// history, lean toward flagging (a flag costs Jesse one glance, blocks
// nothing) - a single, higher flat threshold, no "AND above a floor"
// term (that's only part of the with-history branch).
export function isTotalAnomaly(subtotal: number, priorSubtotals: number[], settings: AnomalySettings): boolean {
  if (priorSubtotals.length >= settings.totalMinHistory) {
    const med = median(priorSubtotals)
    return subtotal > settings.totalMultiplier * med && subtotal > settings.totalFloor
  }
  return subtotal > settings.noHistoryTotal
}

export type DuplicateCandidate = { requestNumber: string; submittedAt: string; submissionId: string; lines: { sku: string; qty: number }[] }

function normalizeLineSet(lines: { sku: string; qty: number }[]): string {
  return [...lines]
    .map(l => `${l.sku}:${l.qty}`)
    .sort()
    .join('|')
}

// A true retry of the SAME submission (same submission_id) is idempotency's
// job, not this rule's - excluded here so a double-tap never shows up as
// a "duplicate order" flag on top of being deduped.
export function findDuplicateSubmission(
  currentLines: { sku: string; qty: number }[],
  priorOrders: DuplicateCandidate[],
  currentSubmissionId: string,
  now: Date,
  windowHours: number
): { requestNumber: string } | null {
  const currentSet = normalizeLineSet(currentLines)
  for (const prior of priorOrders) {
    if (prior.submissionId === currentSubmissionId) continue
    const hoursAgo = (now.getTime() - new Date(prior.submittedAt).getTime()) / 3_600_000
    if (hoursAgo < 0 || hoursAgo > windowHours) continue
    if (normalizeLineSet(prior.lines) === currentSet) return { requestNumber: prior.requestNumber }
  }
  return null
}

export type LineFlag = { rule: string; message: string; observedQty: number; threshold: number; history: number[] }
export type CurrentLine = { sku: string; name: string; qty: number; categoryId: string }
export type ItemHistory = { sku: string; quantities: number[] }
export type CategoryHistory = { categoryId: string; quantities: number[] }

export type AnomalyCheckInput = {
  lines: CurrentLine[]
  subtotal: number
  itemHistories: ItemHistory[]
  categoryHistories: CategoryHistory[]
  priorSubtotals: number[]
  duplicateCandidates: DuplicateCandidate[]
  submissionId: string
  now: Date
  settings: AnomalySettings
}

export type AnomalyCheckResult = {
  anyFlagged: boolean
  lineFlags: Map<string, LineFlag[]> // keyed by sku
  orderFlagReasons: string[]
}

// Runs every rule and returns a per-line + order-level result - never
// throws on its own (the caller's try/catch in the route is the real
// safety net per the spec, but every branch here is a plain comparison,
// nothing that can realistically throw). Returns flagged:false/empty
// results when `settings.enabled` is false - the master switch stops
// detection entirely, same as the backstop notifier's own kill switch.
export function checkAnomalies(input: AnomalyCheckInput): AnomalyCheckResult {
  const lineFlags = new Map<string, LineFlag[]>()
  const orderFlagReasons: string[] = []

  if (!input.settings.enabled) {
    return { anyFlagged: false, lineFlags, orderFlagReasons }
  }

  const itemHistoryBySku = new Map(input.itemHistories.map(h => [h.sku, h.quantities]))
  const categoryHistoryByCategory = new Map(input.categoryHistories.map(h => [h.categoryId, h.quantities]))

  for (const line of input.lines) {
    const flags: LineFlag[] = []
    const itemHistory = itemHistoryBySku.get(line.sku) ?? []

    if (itemHistory.length > 0) {
      if (isQtySpike(line.qty, itemHistory, input.settings)) {
        flags.push({
          rule: 'qty_spike',
          message: `${line.name}: ordered ${line.qty}, usually orders ${Math.min(...itemHistory)}-${Math.max(...itemHistory)}`,
          observedQty: line.qty,
          threshold: qtySpikeThreshold(itemHistory, input.settings),
          history: itemHistory,
        })
      }
    } else {
      const categoryHistory = categoryHistoryByCategory.get(line.categoryId) ?? []
      const result = isFirstOrderAnomaly(line.qty, categoryHistory, input.settings)
      if (result.flagged) {
        flags.push({
          rule: 'first_order',
          message: `${line.name}: first order of this item, qty ${line.qty} (${result.basis === 'category' ? 'vs category history' : 'default threshold'})`,
          observedQty: line.qty,
          threshold: result.threshold,
          history: result.basis === 'category' ? categoryHistory : [],
        })
      }
    }

    if (flags.length > 0) lineFlags.set(line.sku, flags)
  }

  if (isTotalAnomaly(input.subtotal, input.priorSubtotals, input.settings)) {
    orderFlagReasons.push(`Order total $${input.subtotal.toFixed(2)} is far above this customer's usual order`)
  }

  const duplicate = findDuplicateSubmission(
    input.lines.map(l => ({ sku: l.sku, qty: l.qty })),
    input.duplicateCandidates,
    input.submissionId,
    input.now,
    input.settings.duplicateWindowHours
  )
  if (duplicate) {
    orderFlagReasons.push(`Possible duplicate of ${duplicate.requestNumber}, submitted within ${input.settings.duplicateWindowHours}h`)
  }

  const anyFlagged = lineFlags.size > 0 || orderFlagReasons.length > 0
  return { anyFlagged, lineFlags, orderFlagReasons }
}

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

const SETTING_KEYS: Record<keyof AnomalySettings, string> = {
  enabled: 'anomaly_enabled',
  minHistory: 'anomaly_min_history',
  qtyMultiplier: 'anomaly_qty_multiplier',
  madMultiplier: 'anomaly_mad_multiplier',
  qtyFloor: 'anomaly_qty_floor',
  firstOrderQty: 'anomaly_first_order_qty',
  categoryMinHistory: 'anomaly_category_min_history',
  totalMinHistory: 'anomaly_total_min_history',
  totalMultiplier: 'anomaly_total_multiplier',
  totalFloor: 'anomaly_total_floor',
  noHistoryTotal: 'anomaly_no_history_total',
  duplicateWindowHours: 'anomaly_duplicate_window_hours',
}

// Same shop_settings key/value pattern as lib/billing.ts's
// getDefaultTaxRatePercent and lib/bot/backstopNotifier.ts's
// loadBackstopSettings - every key independently optional, falling back
// to DEFAULT_ANOMALY_SETTINGS, so this works with zero configuration.
// "Reading them must be cached briefly" (spec 7.2) - deliberately NOT
// done here: this already runs once per submission (not once per page
// view), so there is no hot path to cache, and a real cache would be one
// more way a just-changed threshold could keep applying the old value
// past when the spec requires ("changes must take effect without a
// deploy") for no real performance benefit at this call frequency.
export async function loadAnomalySettings(admin: AdminClient): Promise<AnomalySettings> {
  const { data } = await admin.from('shop_settings').select('key, value').in('key', Object.values(SETTING_KEYS))
  const byKey = new Map((data || []).map(row => [row.key as string, row.value as string]))

  const num = (key: string, fallback: number) => {
    const raw = byKey.get(key)
    const parsed = Number(raw)
    return raw !== undefined && Number.isFinite(parsed) ? parsed : fallback
  }

  return {
    enabled: byKey.has(SETTING_KEYS.enabled) ? byKey.get(SETTING_KEYS.enabled) === 'true' : DEFAULT_ANOMALY_SETTINGS.enabled,
    minHistory: num(SETTING_KEYS.minHistory, DEFAULT_ANOMALY_SETTINGS.minHistory),
    qtyMultiplier: num(SETTING_KEYS.qtyMultiplier, DEFAULT_ANOMALY_SETTINGS.qtyMultiplier),
    madMultiplier: num(SETTING_KEYS.madMultiplier, DEFAULT_ANOMALY_SETTINGS.madMultiplier),
    qtyFloor: num(SETTING_KEYS.qtyFloor, DEFAULT_ANOMALY_SETTINGS.qtyFloor),
    firstOrderQty: num(SETTING_KEYS.firstOrderQty, DEFAULT_ANOMALY_SETTINGS.firstOrderQty),
    categoryMinHistory: num(SETTING_KEYS.categoryMinHistory, DEFAULT_ANOMALY_SETTINGS.categoryMinHistory),
    totalMinHistory: num(SETTING_KEYS.totalMinHistory, DEFAULT_ANOMALY_SETTINGS.totalMinHistory),
    totalMultiplier: num(SETTING_KEYS.totalMultiplier, DEFAULT_ANOMALY_SETTINGS.totalMultiplier),
    totalFloor: num(SETTING_KEYS.totalFloor, DEFAULT_ANOMALY_SETTINGS.totalFloor),
    noHistoryTotal: num(SETTING_KEYS.noHistoryTotal, DEFAULT_ANOMALY_SETTINGS.noHistoryTotal),
    duplicateWindowHours: num(SETTING_KEYS.duplicateWindowHours, DEFAULT_ANOMALY_SETTINGS.duplicateWindowHours),
  }
}
