'use server'

import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { getSessionInfo } from '@/lib/supabase/server'
import { getDefaultTaxRatePercent, roundToCents } from '@/lib/billing'
import { loadPricedCustomerCatalogMap } from '@/lib/orderPage/customerMarginPricing'
import { isUpgradeSku, resolveUpgradeRequestLine } from '@/lib/orderPage/chainsawUpgrades'
import { isQuoteOnRequestPrice } from '@/lib/orderPage/pricing'
import { checkAnomalies, loadAnomalySettings, type CurrentLine } from '@/lib/orderPage/anomaly'
import { loadAnomalyHistory } from '@/lib/orderPage/anomalyHistory'
import {
  buildOrderNotifyEmail,
  buildFlaggedOrderNotifyEmail,
  renderLineFlagMessages,
  buildOrderPushPayload,
  buildFlaggedOrderPushPayload,
} from '@/lib/orderPage/orderNotify'
import { sendEmail } from '@/lib/email'
import { sendPushToAdmins } from '@/lib/push'
import { isPublicRateLimited, recordPublicRateLimitHit } from '@/lib/orderPage/publicRateLimit'

const MAX_LINES = 100
const MAX_QTY_PER_LINE = 999
const MAX_NOTES_LENGTH = 2000
const SUBMIT_BUCKET = 'order_submit'
const SUBMIT_LIMIT = 10
const SUBMIT_WINDOW_MINUTES = 15
const DEFAULT_NOTIFY_EMAIL = 'jesse@savagechainsaws.com'

export type OrderAccessInput = { kind: 'link'; linkId: string } | { kind: 'order_user'; orderUserId: string } | { kind: 'portal' }

export type SubmitOrderInput = {
  access: OrderAccessInput
  submissionId: string
  lines: { sku: string; qty: number }[]
  upgradeLines?: { id: string; make: string; model: string; qty: number }[]
  notes: string
  honeypot: string
}

export type SubmitOrderResult = { ok: true; requestNumber: string | null } | { ok: false; error: string }

// Public-facing entry point for every order submission (link, order-user,
// and portal paths alike - see app/components/OrderPageClient.tsx). Never
// trusts anything from the browser except WHICH access context and WHICH
// (sku, qty) pairs were picked - every price, name, and the customer_id
// itself are re-derived here, server-side, from the live catalog (spec
// 4.3/6: "never trust prices, names, item ids or totals sent by the
// browser. Recompute everything from the DB at submit time").
export async function submitOrderRequestAction(input: SubmitOrderInput): Promise<SubmitOrderResult> {
  // Honeypot - a real visitor never fills this hidden field. Return the
  // same success shape a real submission gets, but do nothing: never tell
  // an automated filler it was caught, and never let it find out whether
  // its other fields had any effect either.
  if (input.honeypot) return { ok: true, requestNumber: null }

  const admin = createAdminClient()
  if (!admin) return { ok: false, error: 'Ordering is not available right now. Please try again shortly.' }

  const headersList = await headers()
  const ip = (headersList.get('x-forwarded-for') || 'unknown').split(',')[0]!.trim()
  if (await isPublicRateLimited(admin, SUBMIT_BUCKET, ip, SUBMIT_LIMIT, SUBMIT_WINDOW_MINUTES)) {
    return { ok: false, error: 'Too many submissions from this connection recently. Please try again shortly.' }
  }

  if (!input.submissionId || typeof input.submissionId !== 'string') return { ok: false, error: 'Missing submission id.' }
  const catalogLines = Array.isArray(input.lines) ? input.lines : []
  const upgradeLinesInput = Array.isArray(input.upgradeLines) ? input.upgradeLines : []
  if (catalogLines.length === 0 && upgradeLinesInput.length === 0) return { ok: false, error: 'Add at least one item before submitting.' }
  if (catalogLines.length + upgradeLinesInput.length > MAX_LINES) return { ok: false, error: `Orders are limited to ${MAX_LINES} line items.` }
  const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim().slice(0, MAX_NOTES_LENGTH) : null

  await recordPublicRateLimitHit(admin, SUBMIT_BUCKET, ip)

  // Idempotency replay - the same submission_id (a client-generated id,
  // regenerated only on a genuinely new order) returns the original
  // request_number rather than creating a second row.
  const { data: existingBySubmission } = await admin
    .from('order_requests')
    .select('request_number')
    .eq('submission_id', input.submissionId)
    .maybeSingle()
  if (existingBySubmission) return { ok: true, requestNumber: existingBySubmission.request_number }

  let customerId: string
  let submittedVia: 'link' | 'order_user' | 'portal'
  let linkId: string | null = null
  let linkLabel: string | null = null
  let orderUserId: string | null = null
  let submitterName: string | null = null
  let submitterEmail: string | null = null

  if (input.access.kind === 'link') {
    const { data: link } = await admin
      .from('order_page_links')
      .select('id, customer_id, label, revoked_at')
      .eq('id', input.access.linkId)
      .maybeSingle()
    if (!link || link.revoked_at) return { ok: false, error: 'This order link is no longer valid.' }
    customerId = link.customer_id
    submittedVia = 'link'
    linkId = link.id
    linkLabel = link.label
  } else if (input.access.kind === 'order_user') {
    const { data: orderUser } = await admin
      .from('customer_order_users')
      .select('id, customer_id, name, email, active')
      .eq('id', input.access.orderUserId)
      .maybeSingle()
    // Re-checked fresh on every submission, never just at sign-in (spec
    // 3.5: "re-check active on every request") - a deactivated order user
    // mid-session can no longer submit, even with a page already loaded.
    if (!orderUser || !orderUser.active) return { ok: false, error: 'Your access has been deactivated. Contact Savage Chainsaws.' }
    customerId = orderUser.customer_id
    submittedVia = 'order_user'
    orderUserId = orderUser.id
    submitterName = orderUser.name
    submitterEmail = orderUser.email
  } else if (input.access.kind === 'portal') {
    const { user } = await getSessionInfo()
    if (!user) return { ok: false, error: 'Please sign in again.' }
    const { data: customer } = await admin.from('customers').select('id, name, email').eq('auth_user_id', user.id).maybeSingle()
    if (!customer) return { ok: false, error: 'No customer record on this account.' }
    customerId = customer.id
    submittedVia = 'portal'
    submitterName = customer.name
    submitterEmail = customer.email
  } else {
    return { ok: false, error: 'This order page is a reference view and cannot submit an order.' }
  }

  const { data: customerRow } = await admin.from('customers').select('name').eq('id', customerId).maybeSingle()
  const customerName = customerRow?.name || 'Customer'

  const catalogMap = await loadPricedCustomerCatalogMap(admin, customerId, { linkId })

  // Merge duplicate skus in the payload (sum qty) before resolving - the
  // UI never produces these (qty state is keyed by sku), but a tampered
  // payload could send the same sku twice to try to dodge a per-line cap.
  const mergedBySku = new Map<string, number>()
  for (const rawLine of catalogLines) {
    const sku = typeof rawLine?.sku === 'string' ? rawLine.sku : ''
    const qty = Number(rawLine?.qty)
    if (!sku || !Number.isInteger(qty) || qty <= 0) {
      return { ok: false, error: 'This order could not be submitted - please refresh and try again.' }
    }
    // Upgrade quote items are never accepted through the priced catalog
    // line list - they have their own payload, resolved from the bundled
    // catalog below, so a tampered sku cannot sneak a quote item in as a
    // $0 catalog purchase.
    if (isUpgradeSku(sku)) return { ok: false, error: 'This order could not be submitted - please refresh and try again.' }
    mergedBySku.set(sku, (mergedBySku.get(sku) || 0) + qty)
  }

  const mergedUpgrades = new Map<string, { id: string; make: string; model: string; qty: number }>()
  for (const rawLine of upgradeLinesInput) {
    const resolved = resolveUpgradeRequestLine(rawLine || {})
    if (!resolved.ok) return resolved
    const key = `${resolved.line.id}::${resolved.line.make}::${resolved.line.model}`
    const existing = mergedUpgrades.get(key)
    mergedUpgrades.set(key, {
      id: resolved.line.id,
      make: resolved.line.make,
      model: resolved.line.model,
      qty: (existing?.qty || 0) + resolved.line.qty,
    })
  }
  if (mergedBySku.size + mergedUpgrades.size > MAX_LINES) return { ok: false, error: `Orders are limited to ${MAX_LINES} line items.` }

  type ResolvedLine = {
    sku: string
    catalogItemId: string | null
    name: string
    specs: string | null
    notes: string | null
    categoryId: string | null
    qty: number
    unitPrice: number
    lineTotal: number
    quoteOnRequest: boolean
  }
  const resolvedLines: ResolvedLine[] = []
  for (const [sku, qty] of mergedBySku) {
    if (qty > MAX_QTY_PER_LINE) return { ok: false, error: `One item's quantity exceeds the maximum of ${MAX_QTY_PER_LINE}.` }
    const catalogItem = catalogMap.get(sku)
    // Rejects an item that isn't in THIS customer's active catalog right
    // now, whatever the browser's own (possibly stale) page state said -
    // covers a revoked assignment, a sku from another customer's catalog,
    // or a sku that never existed at all, identically.
    if (!catalogItem) return { ok: false, error: 'One or more items are no longer available. Please refresh and try again.' }
    resolvedLines.push({
      sku,
      catalogItemId: catalogItem.catalogItemId,
      name: catalogItem.name,
      specs: catalogItem.specs,
      notes: catalogItem.notes,
      categoryId: catalogItem.categoryId,
      qty,
      unitPrice: catalogItem.price,
      lineTotal: isQuoteOnRequestPrice(catalogItem.price) ? 0 : roundToCents(catalogItem.price * qty),
      quoteOnRequest: isQuoteOnRequestPrice(catalogItem.price),
    })
  }
  for (const pending of mergedUpgrades.values()) {
    if (pending.qty > MAX_QTY_PER_LINE) return { ok: false, error: `One item's quantity exceeds the maximum of ${MAX_QTY_PER_LINE}.` }
    const resolved = resolveUpgradeRequestLine(pending)
    if (!resolved.ok) return resolved
    resolvedLines.push({
      sku: resolved.line.sku,
      catalogItemId: null,
      name: resolved.line.name,
      specs: resolved.line.specs,
      notes: null,
      categoryId: null,
      qty: resolved.line.qty,
      unitPrice: 0,
      lineTotal: 0,
      quoteOnRequest: true,
    })
  }

  const subtotal = roundToCents(
    resolvedLines.reduce((sum, l) => (isQuoteOnRequestPrice(l.unitPrice) ? sum : sum + l.lineTotal), 0)
  )
  const taxRatePercent = await getDefaultTaxRatePercent(admin)
  const tax = roundToCents((subtotal * taxRatePercent) / 100)
  const total = roundToCents(subtotal + tax)

  const { data: requestNumber, error: numberError } = await admin.rpc('next_order_request_number')
  if (numberError || !requestNumber) return { ok: false, error: 'Could not generate a request number. Please try again.' }

  const { data: orderRow, error: insertError } = await admin
    .from('order_requests')
    .insert({
      request_number: requestNumber,
      customer_id: customerId,
      submitted_via: submittedVia,
      link_id: linkId,
      link_label: linkLabel,
      order_user_id: orderUserId,
      submitter_name: submitterName,
      submitter_email: submitterEmail,
      submission_id: input.submissionId,
      status: 'new',
      customer_notes: notes,
      tax_rate: taxRatePercent,
      est_subtotal: subtotal,
      est_tax: tax,
      est_total: total,
    })
    .select('id')
    .single()
  if (insertError || !orderRow) {
    // A genuinely concurrent duplicate submit (same submissionId) could
    // lose the race against the replay check above - still a successful
    // replay, not a real error, since the other request's insert won.
    if (insertError?.code === '23505') {
      const { data: raceExisting } = await admin.from('order_requests').select('request_number').eq('submission_id', input.submissionId).maybeSingle()
      if (raceExisting) return { ok: true, requestNumber: raceExisting.request_number }
    }
    return { ok: false, error: insertError?.message || 'Could not save the order request.' }
  }

  await admin.from('order_request_items').insert(
    resolvedLines.map((l) => ({
      order_request_id: orderRow.id,
      catalog_item_id: l.catalogItemId,
      sku: l.sku,
      name: l.name,
      specs: l.specs,
      qty: l.qty,
      unit_price: l.unitPrice,
      line_total: l.lineTotal,
    }))
  )

  const submittedBy = linkLabel || submitterName || 'Customer'
  const detailUrl = `https://app.savagechainsaws.com/order-requests/${orderRow.id}`

  // Owner notification - fires for every submission, after the request is
  // already safely saved (a failure here must never lose or fail the
  // order, spec 7). Never throws out of this action: notification is
  // best-effort, the order itself is already durable.
  try {
    const { data: setting } = await admin.from('shop_settings').select('value').eq('key', 'order_notify_email').maybeSingle()
    const notifyEmail = setting?.value || DEFAULT_NOTIFY_EMAIL
    const { subject, html } = buildOrderNotifyEmail({
      requestNumber,
      customerName,
      submittedBy,
      lines: resolvedLines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal, notes: l.notes, quoteOnRequest: l.quoteOnRequest })),
      subtotal,
      taxRate: taxRatePercent,
      tax,
      total,
      customerNotes: notes,
      detailUrl,
    })
    const emailResult = await sendEmail({ to: notifyEmail, subject, html })
    if (!emailResult.ok) {
      console.error('order notify email failed:', emailResult.error)
      await admin.from('order_requests').update({ notify_error: emailResult.error }).eq('id', orderRow.id)
    }
    await sendPushToAdmins(buildOrderPushPayload(requestNumber, customerName))
  } catch (err) {
    console.error('order notify failed:', err)
  }

  // Anomaly checks - run AFTER the order is already saved and the
  // response is otherwise fully determined, inside its own try/catch
  // (spec 7.2: "a failure in the check must never fail or lose the
  // order"). The customer-facing result below is byte-for-byte identical
  // whether or not anything is flagged.
  try {
    const settings = await loadAnomalySettings(admin)
    const pricedLines = resolvedLines.filter((l) => !l.quoteOnRequest && l.categoryId)
    const categoryIdBySku = new Map(pricedLines.map((l) => [l.sku, l.categoryId!]))
    const history = await loadAnomalyHistory(admin, customerId, categoryIdBySku, orderRow.id)
    const currentLines: CurrentLine[] = pricedLines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, categoryId: l.categoryId! }))

    const result = checkAnomalies({
      lines: currentLines,
      subtotal,
      itemHistories: history.itemHistories,
      categoryHistories: history.categoryHistories,
      priorSubtotals: history.priorSubtotals,
      duplicateCandidates: history.duplicateCandidates,
      submissionId: input.submissionId,
      now: new Date(),
      settings,
    })

    if (result.anyFlagged) {
      const lineFlags: Record<string, unknown> = {}
      for (const [sku, flags] of result.lineFlags) {
        lineFlags[sku] = flags.map((f) => ({ rule: f.rule, message: f.message, observed_qty: f.observedQty, threshold: f.threshold, history: f.history }))
      }
      await admin
        .from('order_requests')
        .update({ flagged: true, priority: 'high', flag_reasons: result.orderFlagReasons, anomaly_checked_at: new Date().toISOString() })
        .eq('id', orderRow.id)
      for (const [sku, flags] of result.lineFlags) {
        await admin
          .from('order_request_items')
          .update({ flagged: true, flags: flags.map((f) => ({ rule: f.rule, message: f.message, observed_qty: f.observedQty, threshold: f.threshold, history: f.history })) })
          .eq('order_request_id', orderRow.id)
          .eq('sku', sku)
      }

      const lineFlagMessages = renderLineFlagMessages(result.lineFlags)
      const { data: setting } = await admin.from('shop_settings').select('value').eq('key', 'order_notify_email').maybeSingle()
      const notifyEmail = setting?.value || DEFAULT_NOTIFY_EMAIL
      const { subject, html } = buildFlaggedOrderNotifyEmail({
        requestNumber,
        customerName,
        submittedBy,
        lines: resolvedLines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal, notes: l.notes, quoteOnRequest: l.quoteOnRequest })),
        subtotal,
        taxRate: taxRatePercent,
        tax,
        total,
        customerNotes: notes,
        detailUrl,
        lineFlagMessages,
        orderFlagReasons: result.orderFlagReasons,
      })
      await sendEmail({ to: notifyEmail, subject, html })
      await sendPushToAdmins(buildFlaggedOrderPushPayload(requestNumber, customerName))
    } else {
      await admin.from('order_requests').update({ anomaly_checked_at: new Date().toISOString() }).eq('id', orderRow.id)
    }
  } catch (err) {
    console.error('anomaly check failed:', err)
    await admin
      .from('order_requests')
      .update({ anomaly_check_error: err instanceof Error ? err.message : 'unknown anomaly check error' })
      .eq('id', orderRow.id)
  }

  return { ok: true, requestNumber }
}
