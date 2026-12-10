import type { createClient } from './supabase/server'

// Florida sales tax + card-surcharge rules shared by both invoice-creation
// routes (app/api/invoice/route.ts for a tracked unit, app/api/invoice/
// custom/route.ts for a standalone invoice) so the two never drift apart.
//
// Tax rule (Fla. Admin. Code 12A-1.006): once any tangible part/material is
// transferred to the customer, the ENTIRE invoice - labor included - is
// taxable, not just the parts. A labor-only invoice (no parts/materials at
// all) owes no sales tax. That same parts-present/absent split is also
// what selects the labor line's type code, carried over from Jesse's prior
// shop's POS convention:
//   STLA   = Sales Tax Labor Add-on      (parts present, labor is taxable)
//   NTSTLA = Non-Taxable [STIHL] Labor Add-on (labor-only, no parts)
export type LaborType = 'STLA' | 'NTSTLA'

export type BillingLine = { description: string; amount: number }

export type BillingBreakdown = {
  // Full pre-tax subtotal (taxableSubtotal + otherCharges) - what actually
  // shows as "Subtotal" before tax/surcharge lines.
  subtotal: number
  hasParts: boolean
  laborType: LaborType
  taxRatePercent: number
  taxAmount: number
  taxLine: BillingLine | null
  // True whenever the invoice is labor-only (no parts/materials) - the PDF
  // prints "Labor Only - No Parts or Materials Provided" whenever this is
  // set, for the audit trail Fla. Admin. Code 12A-1.006 exemption relies on.
  laborOnlyNote: boolean
  surchargeAmount: number
  surchargeLine: BillingLine | null
  grandTotal: number
}

export function computeInvoiceBilling({
  // Parts + labor only - the tax base per Fla. Admin. Code 12A-1.006 ("the
  // FULL subtotal (labor + parts combined)"). Never includes the priority
  // fee or referral discount below, since neither is a part or labor charge.
  taxableSubtotal,
  // Priority fee minus referral discount (or whatever other non-parts/labor
  // charges an invoice carries) - added to the pre-tax subtotal and to the
  // card-surcharge base (the full amount actually running through the
  // card), but never taxed.
  otherCharges,
  hasParts,
  taxRatePercent,
  includeCardSurcharge,
}: {
  taxableSubtotal: number
  otherCharges: number
  hasParts: boolean
  taxRatePercent: number
  includeCardSurcharge: boolean
}): BillingBreakdown {
  const laborType: LaborType = hasParts ? 'STLA' : 'NTSTLA'
  const subtotal = taxableSubtotal + otherCharges
  // Tax is zero for a labor-only invoice regardless of what rate was
  // entered - the rate only ever applies once parts/materials are present -
  // and is computed on parts+labor only, never on the priority fee/referral
  // discount folded into otherCharges.
  const taxAmount = hasParts ? Math.round(taxableSubtotal * (taxRatePercent / 100) * 100) / 100 : 0
  const taxLine: BillingLine | null = hasParts
    ? { description: `FL Sales Tax (${taxRatePercent}%)`, amount: taxAmount }
    : null

  // Surcharge is 3% of the full subtotal (parts + labor + priority fee -
  // referral discount) plus tax combined - the full amount that would
  // actually run through the card - never of the taxable subtotal alone,
  // and only ever added when Jesse leaves the surcharge toggle on (it's
  // meant for credit-card-via-Stripe payments only; he unchecks it, or
  // re-generates the invoice with it unchecked, for Zelle/Cash App/debit
  // payers).
  const surchargeAmount = includeCardSurcharge
    ? Math.round((subtotal + taxAmount) * 0.03 * 100) / 100
    : 0
  const surchargeLine: BillingLine | null =
    includeCardSurcharge && surchargeAmount > 0
      ? { description: 'Card Processing Fee (3%)', amount: surchargeAmount }
      : null

  const grandTotal = subtotal + taxAmount + surchargeAmount

  return {
    subtotal,
    hasParts,
    laborType,
    taxRatePercent,
    taxAmount,
    taxLine,
    laborOnlyNote: !hasParts,
    surchargeAmount,
    surchargeLine,
    grandTotal,
  }
}

// Reconstructs an editable Parts/Labor breakdown from a previously-saved
// invoice's flat line_items array (see app/api/invoice/route.ts) so an
// existing invoice can be re-opened for editing without a schema change to
// tag each stored line's category. The array has no explicit "kind" field,
// so this leans on the exact conventions that route always writes: labor
// descriptions are suffixed " (STLA)"/" (NTSTLA)", and the tax/surcharge/
// priority-fee/referral-discount lines each have a fixed, recognizable
// description. Anything left over is treated as a Parts line - the only
// category with no distinguishing marker of its own.
export function parseInvoiceLineItemsForEdit(lineItems: BillingLine[] | null | undefined) {
  const partsItems: { description: string; price: string }[] = []
  const laborItems: { description: string; price: string }[] = []
  let priorityFee = 0
  let referralDiscountAmount = 0

  for (const li of lineItems || []) {
    if (/^FL Sales Tax \(/.test(li.description)) continue
    if (li.description === 'Card Processing Fee (3%)') continue
    if (/^Referral Discount \(/.test(li.description)) {
      referralDiscountAmount = Math.abs(li.amount)
      continue
    }
    if (li.description === 'Priority Fee') {
      priorityFee = li.amount
      continue
    }
    const laborMatch = li.description.match(/^(.*) \((?:STLA|NTSTLA)\)$/)
    if (laborMatch) {
      laborItems.push({ description: laborMatch[1], price: String(li.amount) })
    } else {
      partsItems.push({ description: li.description, price: String(li.amount) })
    }
  }

  return {
    partsItems: partsItems.length > 0 ? partsItems : [{ description: '', price: '' }],
    laborItems: laborItems.length > 0 ? laborItems : [{ description: '', price: '' }],
    priorityFee,
    referralDiscountAmount,
  }
}

export const CARD_SURCHARGE_DISCLOSURE =
  'A 3% card processing fee applies to credit card payments. No fee for Zelle, Cash App, or debit.'

export const LABOR_ONLY_NOTE = 'Labor Only - No Parts or Materials Provided'

export const DEFAULT_FL_SALES_TAX_RATE_PERCENT = 7

// Flat minimum charge for a mobile dispatch - the "+ Service Call" quick-add
// button on the Labor group (see InvoiceItemGroup) pre-fills a new labor
// line with this description and amount, covering the shop's minimum
// mileage. The amount is just a starting point: it stays a normal editable
// line afterward, so a job further out than the minimum can be bumped up
// by hand before the invoice is submitted. Just a client-side convenience -
// nothing server-side treats "Service Call" as special, unlike Priority Fee.
export const SERVICE_CALL_DESCRIPTION = 'Service Call'
export const SERVICE_CALL_DEFAULT_AMOUNT = 75

// Shop labor rate for timed Labor lines - entered as minutes on the invoice
// forms, which pre-fill the line amount as minutes x this rate (see
// InvoiceItemGroup's minutesField). Applies to every Labor line regardless
// of STLA/NTSTLA - a timed repair is timed the same way whether or not
// parts are also on the invoice.
export const LABOR_RATE_PER_MINUTE = 1.67

// Shop-wide default (Settings -> FL Sales Tax Rate on the dashboard),
// looked up fresh on every invoice-creation request rather than cached -
// this is exactly the "easy for Jesse to change later" lever for jobs
// outside Seminole County, and every form field that reads it also lets
// him override it per-invoice on top of whatever this returns.
// Rounds to the nearest cent - every money value in this app is stored/
// compared in dollars (numeric), not integer cents, so repeated arithmetic
// (summing line items, subtracting payments) can drift by floating-point
// noise (e.g. 10.1 + 0.2 landing on 10.299999999999999) well before it ever
// reaches a dollar sign on screen. Call this at the end of any money
// computation, not after every intermediate step.
export function roundToCents(amount: number): number {
  return Math.round(amount * 100) / 100
}

// True only if `amount`, once multiplied into cents, lands within floating-
// point noise of a whole number - i.e. it has at most 2 decimal places.
// Used to REJECT a bad input (e.g. 10.999), not to silently round it away -
// rounding happens separately, only after this already passed.
export function hasAtMostTwoDecimals(amount: number): boolean {
  return Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6
}

// The one place "how much is still owed on this invoice" is computed -
// amount minus every real invoice_payments row, never re-derived from
// line_items (the abandoned "negative line item" convention - see
// CHANGELOG.md 2026-12-09). Deliberately a pure function, not DB-coupled:
// every caller (admin actions, bot routes, dashboard totals) already has
// both pieces in hand from its own query, and a plain client-vs-service-
// role-client type mismatch isn't worth fighting for a two-line sum (see
// lib/bot/invoiceService.ts's getDefaultTaxRatePercentAdmin for the same
// reasoning).
//
// `paidAt` short-circuits straight to 0, before any subtraction - a paid
// invoice is closed, full stop, regardless of what invoice_payments
// happens to contain. This matters most for every invoice paid BEFORE
// invoice_payments existed (e.g. SC-0014..SC-0043, closed out via Stripe/
// Square/a manual mark-paid): those have paid_at set and zero
// invoice_payments rows, so without this check their "balance" would
// compute as the full original amount - i.e. a paid invoice would look
// like it's still owed in full, everywhere this function feeds a
// dashboard, a payment link, or an email. Pass the invoice's own `paid_at`
// (or any other already-known paid signal) every time it's in hand, even
// when the caller's own query already filtered to unpaid rows only - the
// cost of passing it is zero, and the alternative is this exact bug
// reappearing the next time a filter changes.
export function getInvoiceBalance(amount: number, payments: { amount: number }[], paidAt?: string | null): number {
  if (paidAt) return 0
  const paid = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
  return roundToCents((Number(amount) || 0) - paid)
}

export async function getDefaultTaxRatePercent(
  supabase: Awaited<ReturnType<typeof createClient>>
): Promise<number> {
  const { data } = await supabase
    .from('shop_settings')
    .select('value')
    .eq('key', 'fl_sales_tax_rate_percent')
    .maybeSingle()
  const parsed = Number(data?.value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_FL_SALES_TAX_RATE_PERCENT
}
