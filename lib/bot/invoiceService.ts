import type { createAdminClient } from '@/lib/supabase/admin'
import { renderInvoicePdf, type InvoiceLineItem } from '@/lib/invoicePdf'
import { computeInvoiceBilling, DEFAULT_FL_SALES_TAX_RATE_PERCENT, hasAtMostTwoDecimals, roundToCents } from '@/lib/billing'
import { toTitleCase, normalizeEmail } from '@/lib/text'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type InvoicePaymentRecord = {
  amount: number
  method: string
  paidOn: string
  note?: string | null
}

export type BotLineItemInput = { description: string; qty?: number; unit_price: number }

// Same shop_settings lookup as lib/billing.ts's getDefaultTaxRatePercent,
// duplicated rather than imported - that function's parameter is typed
// against the RLS-bound session client from lib/supabase/server, and the
// service-role admin client these bot routes use is a structurally
// different generic instantiation of @supabase/supabase-js's createClient.
// Forcing one signature to accept both isn't worth it for a 6-line query.
export async function getDefaultTaxRatePercentAdmin(admin: AdminClient): Promise<number> {
  const { data } = await admin
    .from('shop_settings')
    .select('value')
    .eq('key', 'fl_sales_tax_rate_percent')
    .maybeSingle()
  const parsed = Number(data?.value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_FL_SALES_TAX_RATE_PERCENT
}

export const MAX_LINE_ITEM_DESCRIPTION_LENGTH = 200
export const MAX_LINE_ITEMS = 100

// Descriptions the system itself generates for tax/fee/discount lines (see
// classifyStoredLineItems below, and lib/billing.ts's parseInvoiceLineItemsForEdit)
// - a bot submitting a line item that collides with one of these would
// either get silently miscategorized on the next PDF re-render (treated as
// an "other charge" instead of a real line) or, worse, let a bot fake a
// discount/tax adjustment as if it were a real line item. Checked loosely
// (case-insensitive substring/prefix) rather than an exact match, since the
// real ones carry a variable rate/percent in parentheses.
const RESERVED_LINE_PATTERNS: RegExp[] = [/fl\s*sales\s*tax/i, /card\s*processing\s*fee/i, /referral\s*discount/i, /^priority\s*fee$/i]

export function isReservedLineDescription(description: string): boolean {
  return RESERVED_LINE_PATTERNS.some(p => p.test(description))
}

export type LineItemValidationResult = { ok: true; items: InvoiceLineItem[] } | { ok: false; error: string }

// Validates AND converts the bot API's flat {description, qty, unit_price}
// request shape into the InvoiceLineItem[] shape every other part of this
// app stores/renders - shared by POST /invoices and PATCH /invoices/:number
// so the two can never drift (a bot could otherwise create an invoice PATCH
// couldn't, or vice versa). qty is NOT floored (a bot billing 2.5 hours of
// labor time is legitimate) but is capped at 2 decimal places same as
// unit_price, and multiplies into the line's actual billed amount - same
// convention as app/api/invoice/route.ts's parts lines (and gets appended to
// the printed description, e.g. "Oil Change x2", when it isn't exactly 1).
export function validateAndBuildLineItems(items: unknown): LineItemValidationResult {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: 'line_items must include at least one item' }
  }
  if (items.length > MAX_LINE_ITEMS) {
    return { ok: false, error: `line_items cannot exceed ${MAX_LINE_ITEMS} lines` }
  }

  const built: InvoiceLineItem[] = []
  for (let i = 0; i < items.length; i++) {
    const raw = (items[i] || {}) as Partial<BotLineItemInput>
    const description = (raw.description || '').trim()
    if (!description) return { ok: false, error: `line_items[${i}]: description is required` }
    if (description.length > MAX_LINE_ITEM_DESCRIPTION_LENGTH) {
      return { ok: false, error: `line_items[${i}]: description cannot exceed ${MAX_LINE_ITEM_DESCRIPTION_LENGTH} characters` }
    }
    if (isReservedLineDescription(description)) {
      return {
        ok: false,
        error: `line_items[${i}]: "${description}" collides with a reserved line description - tax/card fee/discount/priority fee are computed automatically and can't be submitted as a line item`,
      }
    }

    const unitPrice = Number(raw.unit_price)
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
      return { ok: false, error: `line_items[${i}]: unit_price must be a positive number` }
    }
    if (!hasAtMostTwoDecimals(unitPrice)) {
      return { ok: false, error: `line_items[${i}]: unit_price can have at most 2 decimal places` }
    }

    const qty = raw.qty === undefined || raw.qty === null ? 1 : Number(raw.qty)
    if (!Number.isFinite(qty) || qty <= 0) {
      return { ok: false, error: `line_items[${i}]: qty must be a positive number` }
    }
    if (!hasAtMostTwoDecimals(qty)) {
      return { ok: false, error: `line_items[${i}]: qty can have at most 2 decimal places` }
    }

    built.push({
      description: qty !== 1 ? `${description} x${qty}` : description,
      amount: roundToCents(unitPrice * qty),
    })
  }
  return { ok: true, items: built }
}

// Splits a previously-saved invoice's flat line_items array back into the
// Parts/Labor/Other groups renderInvoicePdf needs, using the same
// recognizable conventions lib/billing.ts's parseInvoiceLineItemsForEdit
// relies on (labor ends with " (STLA)"/" (NTSTLA)"; tax/surcharge/discount/
// priority-fee lines have fixed descriptions). Used only to RE-render an
// unchanged set of line items (recording a payment, marking paid) - never
// to reconstruct editable form fields, so amounts stay numeric instead of
// parseInvoiceLineItemsForEdit's string prices.
export function classifyStoredLineItems(lineItems: InvoiceLineItem[]): {
  partsLineItems: InvoiceLineItem[]
  laborLineItems: InvoiceLineItem[]
  otherLineItems: InvoiceLineItem[]
} {
  const partsLineItems: InvoiceLineItem[] = []
  const laborLineItems: InvoiceLineItem[] = []
  const otherLineItems: InvoiceLineItem[] = []
  for (const li of lineItems) {
    if (
      /^FL Sales Tax \(/.test(li.description) ||
      li.description === 'Card Processing Fee (3%)' ||
      /^Referral Discount \(/.test(li.description) ||
      li.description === 'Priority Fee'
    ) {
      otherLineItems.push(li)
    } else if (/\((?:STLA|NTSTLA)\)$/.test(li.description)) {
      laborLineItems.push(li)
    } else {
      partsLineItems.push(li)
    }
  }
  return { partsLineItems, laborLineItems, otherLineItems }
}

export type PdfCustomerContext = {
  name: string
  email: string | null
  phone: string | null
  logoUrl: string | null
  brandColor: string | null
}
export type PdfUnitContext = { model?: string | null; serialNumber?: string | null; equipmentType?: string | null } | null

// Loads whatever renderInvoicePdf needs to re-render an EXISTING invoice -
// mirrors app/api/invoice/edit/route.ts's own unit-linked-vs-standalone
// branch (a unit-linked invoice's customer identity is always derived live
// from the real unit/customer records; a standalone one uses its own stored
// customer_name/customer_email/unit_model/unit_serial fields).
export async function loadPdfContext(
  admin: AdminClient,
  invoice: {
    unit_id: string | null
    customer_id: string | null
    customer_name: string | null
    customer_email: string | null
    unit_model: string | null
    unit_serial: string | null
  }
): Promise<{ customer: PdfCustomerContext; unit: PdfUnitContext }> {
  if (invoice.unit_id) {
    const { data: unit } = await admin
      .from('units')
      .select('model, serial_number, equipment_type, customer_id')
      .eq('id', invoice.unit_id)
      .maybeSingle()
    const customerId = unit?.customer_id || invoice.customer_id
    const { data: customer } = customerId
      ? await admin.from('customers').select('name, email, phone, logo_url, brand_color').eq('id', customerId).maybeSingle()
      : { data: null }
    return {
      customer: {
        name: customer?.name || invoice.customer_name || 'Customer',
        email: customer?.email ?? invoice.customer_email ?? null,
        phone: customer?.phone ?? null,
        logoUrl: customer?.logo_url ?? null,
        brandColor: customer?.brand_color ?? null,
      },
      unit: unit ? { model: unit.model, serialNumber: unit.serial_number, equipmentType: unit.equipment_type } : null,
    }
  }

  const { data: customer } = invoice.customer_id
    ? await admin.from('customers').select('logo_url, brand_color').eq('id', invoice.customer_id).maybeSingle()
    : { data: null }
  return {
    customer: {
      name: invoice.customer_name || 'Customer',
      email: invoice.customer_email ?? null,
      phone: null,
      logoUrl: customer?.logo_url ?? null,
      brandColor: customer?.brand_color ?? null,
    },
    unit: invoice.unit_model || invoice.unit_serial ? { model: invoice.unit_model, serialNumber: invoice.unit_serial } : null,
  }
}

// Shared render+upload step every mutation endpoint (create, edit, record a
// payment, mark paid) ends with - always the exact same storage filename
// (`${invoiceId}.pdf`) and upsert:true every other invoice route uses, so
// whichever one last touched an invoice is always what pdf_url points to.
export async function renderAndUploadInvoicePdf(
  admin: AdminClient,
  params: {
    invoiceId: string
    invoiceNumber: string
    invoiceDate: string
    customer: PdfCustomerContext
    unit: PdfUnitContext
    partsLineItems: InvoiceLineItem[]
    laborLineItems: InvoiceLineItem[]
    otherLineItems: InvoiceLineItem[]
    logoUrl: string
    laborOnlyNote: boolean
    showCardSurchargeDisclosure: boolean
    notes: string | null
    payments?: InvoicePaymentRecord[]
    balanceDue?: number | null
  }
): Promise<{ pdfUrl: string | null; error: string | null }> {
  const pdfBuffer = await renderInvoicePdf({
    invoiceNumber: params.invoiceNumber,
    invoiceDate: params.invoiceDate,
    customer: params.customer,
    unit: params.unit,
    partsLineItems: params.partsLineItems,
    laborLineItems: params.laborLineItems,
    otherLineItems: params.otherLineItems,
    logoUrl: params.logoUrl,
    laborOnlyNote: params.laborOnlyNote,
    showCardSurchargeDisclosure: params.showCardSurchargeDisclosure,
    notes: params.notes,
    payments: params.payments,
    balanceDue: params.balanceDue ?? null,
  })

  const fileName = `${params.invoiceId}.pdf`
  const { error: uploadError } = await admin.storage.from('invoices').upload(fileName, pdfBuffer, {
    contentType: 'application/pdf',
    upsert: true,
  })
  if (uploadError) {
    return { pdfUrl: null, error: uploadError.message }
  }
  const { data: { publicUrl } } = admin.storage.from('invoices').getPublicUrl(fileName)
  await admin.from('invoices').update({ pdf_url: publicUrl }).eq('id', params.invoiceId)
  return { pdfUrl: publicUrl, error: null }
}

export function normalizeCustomerName(name: string): string {
  return toTitleCase(name.trim())
}

export function normalizeCustomerEmail(email: string | null | undefined): string | null {
  const trimmed = (email || '').trim()
  return trimmed ? normalizeEmail(trimmed) : null
}

// Recomputes the full billing breakdown for a bot-submitted flat line-item
// list exactly the way app/api/invoice/custom/route.ts does for Parts+Labor,
// except the bot API has no Parts/Labor split of its own - every line it
// submits is rendered under the "Parts" table (so it still gets a visible
// subtotal), per docs/bot-api.md. `taxable` defaults to true (the common
// case - most shop invoices involve parts/materials); a bot can pass
// taxable:false for a labor-only job to get the FL sales-tax exemption
// (Fla. Admin. Code 12A-1.006) lib/billing.ts already encodes.
export async function computeBotInvoiceBilling(
  admin: AdminClient,
  params: { lineItems: InvoiceLineItem[]; applyCardFee: boolean; taxable: boolean }
) {
  const taxRatePercent = await getDefaultTaxRatePercentAdmin(admin)
  const taxableSubtotal = params.lineItems.reduce((sum, li) => sum + li.amount, 0)
  const billing = computeInvoiceBilling({
    taxableSubtotal,
    otherCharges: 0,
    hasParts: params.taxable,
    taxRatePercent,
    includeCardSurcharge: params.applyCardFee,
  })
  const otherLineItems: InvoiceLineItem[] = [
    ...(billing.taxLine ? [billing.taxLine] : []),
    ...(billing.surchargeLine ? [billing.surchargeLine] : []),
  ]
  return { billing, taxRatePercent, otherLineItems }
}
