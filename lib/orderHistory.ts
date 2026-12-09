import type { SupabaseClient } from '@supabase/supabase-js'
import { computeInvoiceBilling, type LaborType } from './billing'

// Internal repeat-order history. Part numbers and supplier names live here
// and on /reorder only. Customer invoices keep the product name, quantity,
// and price — never a part number or a supplier name copied from this record.

export type LineKind = 'part' | 'labor'

export type HistoryLine = {
  productName: string
  partNumber: string | null
  oemPartNumber: string | null
  quantity: number
  unitPrice: number | null
  kind: LineKind
}

export type CaptureOrderInput = {
  customerId: string | null
  customerName: string
  orderedAt: string
  reference: string
  invoiceId: string
  lines: HistoryLine[]
}

export type DraftLineInput = {
  description: string
  quantity: number
  unitPrice: number | null
  partNumber: string | null
  oemPartNumber: string | null
  kind: LineKind
}

export type PreparedDraftLine = {
  description: string
  quantity: number
  unitPrice: number
  amount: number
  kind: LineKind
}

export type DraftInvoiceContent = {
  status: 'draft'
  lineItems: { description: string; amount: number }[]
  amount: number
  salesTaxRate: number
  salesTaxAmount: number
  cardSurchargeAmount: 0
  laborType: LaborType
  sentAt: null
  pdfUrl: null
  stripePaymentLinkUrl: null
  squarePaymentLinkUrl: null
}

type StoredInvoiceItem = { description: string; amount: number; sku?: string | null }

const SKIPPED_INVOICE_LINE = /^(?:FL Sales Tax \(|Card Processing Fee \(3%\)|Referral Discount \(|Priority Fee$)/

function money(amount: number): number {
  return Math.round(amount * 100) / 100
}

function emptyToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

// Tax, card fee, referral discount, and the priority fee are computed
// charges, not something the customer reorders. Labor keeps its own kind
// so a labor-only reorder is not taxed as if it were parts.
export function historyLinesFromStoredInvoiceItems(items: StoredInvoiceItem[] | null | undefined): HistoryLine[] {
  const lines: HistoryLine[] = []
  for (const item of items || []) {
    const raw = (item.description || '').trim()
    if (!raw || SKIPPED_INVOICE_LINE.test(raw)) continue

    let kind: LineKind = 'part'
    let name = raw
    const labor = name.match(/^(.*) \((?:STLA|NTSTLA)\)$/)
    if (labor) {
      kind = 'labor'
      name = labor[1]
    }

    let quantity = 1
    const qty = name.match(/^(.*) x(\d+)$/)
    if (qty) {
      quantity = Math.max(1, parseInt(qty[2], 10) || 1)
      name = qty[1]
    }

    let partNumber = emptyToNull(item.sku)
    let productName = name.trim()
    if (!partNumber) {
      const dashed = productName.match(/^([0-9][0-9A-Za-z .\-]{2,}?)\s+-\s+(.+)$/)
      if (dashed && /\d/.test(dashed[1])) {
        partNumber = dashed[1].trim()
        productName = dashed[2].trim()
      } else {
        const leading = productName.match(/^([A-Z0-9][A-Z0-9-]{2,})\s+(.+)$/)
        if (leading && /\d/.test(leading[1])) {
          partNumber = leading[1]
          productName = leading[2].trim()
        }
      }
    }

    const amount = Number(item.amount)
    lines.push({
      productName,
      partNumber,
      oemPartNumber: null,
      quantity,
      unitPrice: Number.isFinite(amount) ? money(amount / quantity) : null,
      kind,
    })
  }
  return lines
}

// Built from the quantities and unit prices the invoice form still has,
// before descriptions are flattened to "Name x2" and a line total. The
// part number is stored beside the name, not written into it.
export function historyLinesFromPartsAndLabor(input: {
  parts: { description: string; quantity: number; unitPrice: number; partNumber?: string | null }[]
  labor: { description: string; amount: number }[]
}): HistoryLine[] {
  const parts: HistoryLine[] = input.parts
    .filter(part => part.description.trim().length > 0)
    .map(part => ({
      productName: part.description.trim(),
      partNumber: emptyToNull(part.partNumber),
      oemPartNumber: null,
      quantity: Math.max(1, part.quantity || 1),
      unitPrice: Number.isFinite(part.unitPrice) ? money(part.unitPrice) : null,
      kind: 'part',
    }))
  const labor: HistoryLine[] = input.labor
    .filter(line => line.description.trim().length > 0)
    .map(line => ({
      productName: line.description.trim().replace(/ \((?:STLA|NTSTLA)\)$/, ''),
      partNumber: null,
      oemPartNumber: null,
      quantity: 1,
      unitPrice: Number.isFinite(line.amount) ? money(line.amount) : null,
      kind: 'labor',
    }))
  return [...parts, ...labor]
}

// "D'Angelo" and "DeAngelo's" are the same shop customer. Folding the
// apostrophe forms together is what makes the reorder search find them.
export function foldSearch(value: string): string {
  return value
    .toLowerCase()
    .replace(/d['’](?=[a-z])/g, 'de')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .replace(/dangelo/g, 'deangelo')
}

export type SearchableOrder = {
  customerName: string
  reference: string
  lines: { productName: string; partNumber: string | null; oemPartNumber: string | null }[]
}

export function orderMatchesQuery(order: SearchableOrder, query: string): boolean {
  const folded = foldSearch(query)
  if (!folded) return true
  if (foldSearch(order.customerName).includes(folded)) return true
  if (foldSearch(order.reference).includes(folded)) return true
  return order.lines.some(line =>
    foldSearch(line.productName).includes(folded) ||
    foldSearch(line.partNumber || '').includes(folded) ||
    foldSearch(line.oemPartNumber || '').includes(folded)
  )
}

export function searchOrders<T extends SearchableOrder>(orders: T[], query: string): T[] {
  const trimmed = query.trim()
  if (!trimmed) return orders
  return orders.filter(order => orderMatchesQuery(order, trimmed))
}

export function groupOrdersByCustomer<T extends { customerId: string | null; customerName: string; orderedAt: string }>(
  orders: T[]
): { customerId: string | null; customerName: string; orders: T[] }[] {
  const sorted = [...orders].sort((a, b) => (a.orderedAt < b.orderedAt ? 1 : a.orderedAt > b.orderedAt ? -1 : 0))
  const groups = new Map<string, { customerId: string | null; customerName: string; orders: T[] }>()
  for (const order of sorted) {
    const key = order.customerId || `name:${foldSearch(order.customerName)}`
    const existing = groups.get(key)
    if (existing) existing.orders.push(order)
    else groups.set(key, { customerId: order.customerId, customerName: order.customerName, orders: [order] })
  }
  return [...groups.values()]
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The string that is allowed to land on a customer invoice. Strips the
// supplier name "Rotary" and any part number we already know for the line.
export function customerFacingDescription(
  description: string,
  partNumber: string | null,
  oemPartNumber: string | null
): string {
  let name = description.replace(/\s+/g, ' ').trim()
  name = name.replace(/\brotary\b/gi, ' ')
  for (const token of [partNumber, oemPartNumber]) {
    const trimmed = token?.trim()
    if (!trimmed) continue
    name = name.replace(new RegExp(escapeRegExp(trimmed), 'ig'), ' ')
  }
  name = name.replace(/\s+-\s+/g, ' ').replace(/\s+/g, ' ').trim()
  name = name.replace(/^[-–—,./]+|[-–—,./]+$/g, '').trim()
  return name
}

export function prepareReorderDraft(
  lines: DraftLineInput[]
): { ok: true; lines: PreparedDraftLine[] } | { ok: false; error: string } {
  if (lines.length === 0) return { ok: false, error: 'Add at least one line.' }
  const prepared: PreparedDraftLine[] = []
  for (const line of lines) {
    const description = customerFacingDescription(line.description, line.partNumber, line.oemPartNumber)
    if (!description) {
      return { ok: false, error: 'Each line needs a description. Part numbers stay on this page and are not copied onto the invoice.' }
    }
    if (line.unitPrice == null || !Number.isFinite(line.unitPrice) || line.unitPrice < 0) {
      return { ok: false, error: `Enter a unit price for "${description}" before saving. A missing price is left blank rather than guessed.` }
    }
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      return { ok: false, error: `Quantity for "${description}" must be a whole number of at least 1.` }
    }
    const unitPrice = money(line.unitPrice)
    prepared.push({
      description,
      quantity: line.quantity,
      unitPrice,
      amount: money(unitPrice * line.quantity),
      kind: line.kind === 'labor' ? 'labor' : 'part',
    })
  }
  return { ok: true, lines: prepared }
}

// Same billing shape as the admin invoice routes, with two differences the
// reorder action relies on: status is always draft, and the card fee is
// never added. No payment-link fields exist on this object.
export function buildDraftInvoiceContent(lines: PreparedDraftLine[], taxRatePercent: number): DraftInvoiceContent {
  const parts = lines.filter(line => line.kind === 'part')
  const labor = lines.filter(line => line.kind === 'labor')
  const hasParts = parts.length > 0
  const laborType: LaborType = hasParts ? 'STLA' : 'NTSTLA'
  const partsLineItems = parts.map(line => ({
    description: line.quantity > 1 ? `${line.description} x${line.quantity}` : line.description,
    amount: line.amount,
  }))
  const laborLineItems = labor.map(line => ({
    description: `${line.quantity > 1 ? `${line.description} x${line.quantity}` : line.description} (${laborType})`,
    amount: line.amount,
  }))
  const taxableSubtotal = [...partsLineItems, ...laborLineItems].reduce((sum, line) => sum + line.amount, 0)
  const billing = computeInvoiceBilling({
    taxableSubtotal,
    otherCharges: 0,
    hasParts,
    taxRatePercent,
    includeCardSurcharge: false,
  })
  const lineItems = [
    ...partsLineItems,
    ...laborLineItems,
    ...(billing.taxLine ? [billing.taxLine] : []),
  ]
  return {
    status: 'draft',
    lineItems,
    amount: money(lineItems.reduce((sum, line) => sum + line.amount, 0)),
    salesTaxRate: taxRatePercent,
    salesTaxAmount: billing.taxAmount,
    cardSurchargeAmount: 0,
    laborType,
    sentAt: null,
    pdfUrl: null,
    stripePaymentLinkUrl: null,
    squarePaymentLinkUrl: null,
  }
}

// A draft with no PDF, no send, and no payment is an internal working copy.
// Existing drafts that already have a PDF (or are paid) stay visible — this
// only hides the reorder drafts this feature creates.
export function isHiddenUnsentDraft(invoice: {
  status: string | null
  pdf_url: string | null
  sent_at: string | null
  paid_at: string | null
}): boolean {
  return invoice.status === 'draft' && !invoice.pdf_url && !invoice.sent_at && !invoice.paid_at
}

type ExistingOrder = { id: string; invoiceId: string | null }

export type OrderHistoryStore = {
  findByInvoiceId(invoiceId: string): Promise<ExistingOrder | null>
  findByReference(reference: string): Promise<ExistingOrder | null>
  linkInvoice(orderId: string, invoiceId: string): Promise<{ error?: string }>
  insertOrder(input: CaptureOrderInput): Promise<{ error?: string }>
}

export async function captureOrderHistory(
  store: OrderHistoryStore,
  input: CaptureOrderInput
): Promise<{ captured: boolean; linked: boolean; error?: string }> {
  if (!input.reference.trim() || !input.invoiceId || input.lines.length === 0) {
    return { captured: false, linked: false }
  }

  const byInvoice = await store.findByInvoiceId(input.invoiceId)
  if (byInvoice) return { captured: false, linked: false }

  const byReference = await store.findByReference(input.reference)
  if (byReference) {
    if (!byReference.invoiceId) {
      const linked = await store.linkInvoice(byReference.id, input.invoiceId)
      if (linked.error) return { captured: false, linked: false, error: linked.error }
      return { captured: false, linked: true }
    }
    return { captured: false, linked: false }
  }

  const inserted = await store.insertOrder(input)
  if (inserted.error) return { captured: false, linked: false, error: inserted.error }
  return { captured: true, linked: false }
}

type RowResult<T> = { data: T | null; error: { message: string; code?: string } | null }

// Adapts the Supabase client the invoice routes already hold. Writes go to
// customer_orders / customer_order_lines only. invoice_id is set on the
// history row; the invoices row is never updated or deleted here.
export function supabaseOrderHistoryStore(supabase: SupabaseClient): OrderHistoryStore {
  return {
    async findByInvoiceId(invoiceId) {
      const { data, error } = await supabase
        .from('customer_orders')
        .select('id, invoice_id')
        .eq('invoice_id', invoiceId)
        .maybeSingle() as RowResult<{ id: string; invoice_id: string | null }>
      if (error || !data) return null
      return { id: data.id, invoiceId: data.invoice_id }
    },
    async findByReference(reference) {
      const { data, error } = await supabase
        .from('customer_orders')
        .select('id, invoice_id')
        .eq('reference', reference)
        .maybeSingle() as RowResult<{ id: string; invoice_id: string | null }>
      if (error || !data) return null
      return { id: data.id, invoiceId: data.invoice_id }
    },
    async linkInvoice(orderId, invoiceId) {
      const { error } = await supabase
        .from('customer_orders')
        .update({ invoice_id: invoiceId })
        .eq('id', orderId)
      return error ? { error: error.message } : {}
    },
    async insertOrder(input) {
      const { data, error } = await supabase
        .from('customer_orders')
        .insert({
          customer_id: input.customerId,
          customer_name: input.customerName || 'Customer',
          ordered_at: input.orderedAt,
          source: 'invoice',
          reference: input.reference,
          invoice_id: input.invoiceId,
          supplier: null,
        })
        .select('id')
        .single() as RowResult<{ id: string }>
      if (error?.code === '23505') return {}
      if (error || !data) return { error: error?.message || 'Could not record the order.' }

      const { error: lineError } = await supabase.from('customer_order_lines').insert(
        input.lines.map((line, index) => ({
          order_id: data.id,
          position: index + 1,
          product_name: line.productName,
          part_number: line.partNumber,
          oem_part_number: line.oemPartNumber,
          quantity: line.quantity,
          unit_price: line.unitPrice,
          line_kind: line.kind,
        }))
      )
      if (lineError) {
        await supabase.from('customer_orders').delete().eq('id', data.id)
        return { error: lineError.message }
      }
      return {}
    },
  }
}
