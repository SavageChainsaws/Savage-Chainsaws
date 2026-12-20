'use server'

import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { getDefaultTaxRatePercent, roundToCents } from '@/lib/billing'
import { loadRetailCatalogMap } from '@/lib/orderPage/retailCatalog'
import { isQuoteOnRequestPrice } from '@/lib/orderPage/quotePrice'
import { checkAnomalies, loadAnomalySettings, type CurrentLine } from '@/lib/orderPage/anomaly'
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
const MAX_NAME_LENGTH = 200
const MAX_PHONE_LENGTH = 40
const MAX_EMAIL_LENGTH = 320
const SUBMIT_BUCKET = 'catalog_submit'
const SUBMIT_LIMIT = 10
const SUBMIT_WINDOW_MINUTES = 15
const DEFAULT_NOTIFY_EMAIL = 'jesse@savagechainsaws.com'

export type SubmitPublicCatalogInput = {
  submissionId: string
  lines: { sku: string; qty: number }[]
  notes: string
  name: string
  phone: string
  email: string
  honeypot: string
}

export type SubmitPublicCatalogResult = { ok: true; requestNumber: string | null } | { ok: false; error: string }

function isMissingCatalogSchema(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false
  const message = (error.message || '').toLowerCase()
  return (
    error.code === '23514' ||
    error.code === '23502' ||
    message.includes('submitted_via') ||
    message.includes('customer_id') ||
    message.includes('order_requests_customer_or_catalog_check')
  )
}

// Public, unauthenticated retail-catalog inquiry. Never trusts a price,
// name, or item id from the browser - every line is recomputed from the
// live retail catalog. Contact fields are required because there is no
// customer profile behind this path.
export async function submitPublicCatalogRequestAction(
  input: SubmitPublicCatalogInput
): Promise<SubmitPublicCatalogResult> {
  if (input.honeypot) return { ok: true, requestNumber: null }

  const admin = createAdminClient()
  if (!admin) return { ok: false, error: 'Ordering is not available right now. Please try again shortly.' }

  const headersList = await headers()
  const ip = (headersList.get('x-forwarded-for') || 'unknown').split(',')[0]!.trim()
  if (await isPublicRateLimited(admin, SUBMIT_BUCKET, ip, SUBMIT_LIMIT, SUBMIT_WINDOW_MINUTES)) {
    return { ok: false, error: 'Too many submissions from this connection recently. Please try again shortly.' }
  }

  if (!input.submissionId || typeof input.submissionId !== 'string') return { ok: false, error: 'Missing submission id.' }
  if (!Array.isArray(input.lines) || input.lines.length === 0) return { ok: false, error: 'Add at least one item before submitting.' }
  if (input.lines.length > MAX_LINES) return { ok: false, error: `Orders are limited to ${MAX_LINES} line items.` }

  const name = typeof input.name === 'string' ? input.name.trim().slice(0, MAX_NAME_LENGTH) : ''
  const phone = typeof input.phone === 'string' ? input.phone.trim().slice(0, MAX_PHONE_LENGTH) : ''
  const email = typeof input.email === 'string' ? input.email.trim().slice(0, MAX_EMAIL_LENGTH) : ''
  if (!name) return { ok: false, error: 'Please enter your name.' }
  if (!phone) return { ok: false, error: 'Please enter your phone number.' }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Please enter a valid email address.' }

  const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim().slice(0, MAX_NOTES_LENGTH) : null

  await recordPublicRateLimitHit(admin, SUBMIT_BUCKET, ip)

  const { data: existingBySubmission } = await admin
    .from('order_requests')
    .select('request_number')
    .eq('submission_id', input.submissionId)
    .maybeSingle()
  if (existingBySubmission) return { ok: true, requestNumber: existingBySubmission.request_number }

  const catalogMap = await loadRetailCatalogMap(admin)

  const mergedBySku = new Map<string, number>()
  for (const rawLine of input.lines) {
    const sku = typeof rawLine?.sku === 'string' ? rawLine.sku : ''
    const qty = Number(rawLine?.qty)
    if (!sku || !Number.isInteger(qty) || qty <= 0) {
      return { ok: false, error: 'This order could not be submitted - please refresh and try again.' }
    }
    mergedBySku.set(sku, (mergedBySku.get(sku) || 0) + qty)
  }
  if (mergedBySku.size > MAX_LINES) return { ok: false, error: `Orders are limited to ${MAX_LINES} line items.` }

  type ResolvedLine = {
    sku: string
    catalogItemId: string
    name: string
    specs: string | null
    categoryId: string
    qty: number
    unitPrice: number
    lineTotal: number
  }
  const resolvedLines: ResolvedLine[] = []
  for (const [sku, qty] of mergedBySku) {
    if (qty > MAX_QTY_PER_LINE) return { ok: false, error: `One item's quantity exceeds the maximum of ${MAX_QTY_PER_LINE}.` }
    const catalogItem = catalogMap.get(sku)
    if (!catalogItem) return { ok: false, error: 'One or more items are no longer available. Please refresh and try again.' }
    const unitPrice = isQuoteOnRequestPrice(catalogItem.price) ? 0 : catalogItem.price
    resolvedLines.push({
      sku,
      catalogItemId: catalogItem.catalogItemId,
      name: catalogItem.name,
      specs: catalogItem.specs,
      categoryId: catalogItem.categoryId,
      qty,
      unitPrice,
      lineTotal: roundToCents(unitPrice * qty),
    })
  }

  const subtotal = roundToCents(resolvedLines.reduce((sum, l) => sum + l.lineTotal, 0))
  const taxRatePercent = await getDefaultTaxRatePercent(admin)
  const tax = roundToCents((subtotal * taxRatePercent) / 100)
  const total = roundToCents(subtotal + tax)

  const { data: requestNumber, error: numberError } = await admin.rpc('next_order_request_number')
  if (numberError || !requestNumber) return { ok: false, error: 'Could not generate a request number. Please try again.' }

  const { data: orderRow, error: insertError } = await admin
    .from('order_requests')
    .insert({
      request_number: requestNumber,
      customer_id: null,
      submitted_via: 'catalog',
      submitter_name: name,
      submitter_email: email,
      submitted_by_phone: phone,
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
    if (insertError?.code === '23505') {
      const { data: raceExisting } = await admin.from('order_requests').select('request_number').eq('submission_id', input.submissionId).maybeSingle()
      if (raceExisting) return { ok: true, requestNumber: raceExisting.request_number }
    }
    if (isMissingCatalogSchema(insertError)) {
      return { ok: false, error: 'Public catalog requests are not available yet. Please call Savage Chainsaws.' }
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

  const customerName = name
  const submittedBy = `${name} (public retail catalog)`
  const detailUrl = `https://app.savagechainsaws.com/order-requests/${orderRow.id}`

  try {
    const { data: setting } = await admin.from('shop_settings').select('value').eq('key', 'order_notify_email').maybeSingle()
    const notifyEmail = setting?.value || DEFAULT_NOTIFY_EMAIL
    const { subject, html } = buildOrderNotifyEmail({
      requestNumber,
      customerName,
      submittedBy,
      lines: resolvedLines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal, notes: catalogMap.get(l.sku)?.notes ?? null })),
      subtotal,
      taxRate: taxRatePercent,
      tax,
      total,
      customerNotes: notes,
      detailUrl,
    })
    const emailResult = await sendEmail({ to: notifyEmail, subject, html })
    if (!emailResult.ok) {
      console.error('catalog notify email failed:', emailResult.error)
      await admin.from('order_requests').update({ notify_error: emailResult.error }).eq('id', orderRow.id)
    }
    await sendPushToAdmins(buildOrderPushPayload(requestNumber, customerName))
  } catch (err) {
    console.error('catalog notify failed:', err)
  }

  try {
    const settings = await loadAnomalySettings(admin)
    const currentLines: CurrentLine[] = resolvedLines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, categoryId: l.categoryId }))
    const result = checkAnomalies({
      lines: currentLines,
      subtotal,
      itemHistories: [],
      categoryHistories: [],
      priorSubtotals: [],
      duplicateCandidates: [],
      submissionId: input.submissionId,
      now: new Date(),
      settings,
    })

    if (result.anyFlagged) {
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
        lines: resolvedLines.map((l) => ({ sku: l.sku, name: l.name, qty: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal, notes: catalogMap.get(l.sku)?.notes ?? null })),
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
    console.error('catalog anomaly check failed:', err)
    await admin
      .from('order_requests')
      .update({ anomaly_check_error: err instanceof Error ? err.message : 'unknown anomaly check error' })
      .eq('id', orderRow.id)
  }

  return { ok: true, requestNumber }
}
