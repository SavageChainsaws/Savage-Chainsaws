import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { withInvoiceBotAuth, jsonError } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import {
  buildLineItemsFromBotInput,
  computeBotInvoiceBilling,
  computeBalance,
  loadPdfContext,
  renderAndUploadInvoicePdf,
  type BotLineItemInput,
  type InvoicePaymentRecord,
} from '@/lib/bot/invoiceService'
import type { InvoiceLineItem } from '@/lib/invoicePdf'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>
type RouteParams = { params: Promise<{ number: string }> }

async function loadInvoiceByNumber(admin: AdminClient, invoiceNumber: string) {
  return admin
    .from('invoices')
    .select(
      'id, invoice_number, unit_id, customer_id, customer_name, customer_email, unit_model, unit_serial, amount, status, line_items, paid_at, paid_via, archived_at, due_date, notes, created_at, square_payment_link_url, stripe_payment_link_url, invoice_payments(amount, method, paid_on, note)'
    )
    .eq('invoice_number', invoiceNumber)
    .maybeSingle()
}

// GET /api/bot/invoices/:number - one invoice (e.g. SC-0061) with its line
// items, totals, paid status, payments on file, and the running balance.
export async function GET(request: NextRequest, { params }: RouteParams) {
  const { number } = await params
  return withInvoiceBotAuth(request, 'GET /api/bot/invoices/:number', async ({ admin }) => {
    const { data: invoice, error } = await loadInvoiceByNumber(admin, number)
    if (error) return jsonError(500, error.message)
    if (!invoice) return jsonError(404, 'Invoice not found')

    const payments = (invoice.invoice_payments || []).map(p => ({
      amount: Number(p.amount) || 0,
      method: p.method,
      paid_on: p.paid_on,
      note: p.note,
    }))
    const amount = Number(invoice.amount) || 0
    const balance = computeBalance(amount, payments.map(p => ({ amount: p.amount, method: p.method, paidOn: p.paid_on, note: p.note })))

    return NextResponse.json({
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      customer_id: invoice.customer_id,
      customer_name: invoice.customer_name,
      status: invoice.status,
      amount,
      line_items: invoice.line_items,
      paid: !!invoice.paid_at,
      paid_at: invoice.paid_at,
      paid_via: invoice.paid_via,
      archived: !!invoice.archived_at,
      due_date: invoice.due_date,
      notes: invoice.notes,
      created_at: invoice.created_at,
      payments,
      balance,
    })
  })
}

// PATCH /api/bot/invoices/:number - re-submits the full line_items list and
// recomputes everything (tax, card fee, total, PDF) exactly like editing
// does in the admin UI (app/api/invoice/edit/route.ts) - this is NOT a
// partial patch of individual fields. Blocked once an invoice is paid or
// archived: at that point its numbers are a closed financial record, not
// something either bot should still be able to rewrite.
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const { number } = await params
  return withInvoiceBotAuth(request, 'PATCH /api/bot/invoices/:number', async ({ admin, caller }) => {
    const { data: invoice, error: loadError } = await loadInvoiceByNumber(admin, number)
    if (loadError) return jsonError(500, loadError.message)
    if (!invoice) return jsonError(404, 'Invoice not found')
    if (invoice.paid_at) return jsonError(409, 'This invoice is already paid and cannot be edited.')
    if (invoice.archived_at) return jsonError(409, 'This invoice is archived and cannot be edited.')

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonError(400, 'Invalid JSON body')

    const rawLineItems = Array.isArray(body.line_items) ? (body.line_items as BotLineItemInput[]) : []
    const applyCardFee = body.apply_card_fee !== false
    const taxable = body.taxable !== false
    const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null

    const lineItems = buildLineItemsFromBotInput(rawLineItems)
    if (lineItems.length === 0) return jsonError(400, 'line_items must include at least one item with a description and unit_price')

    const { otherLineItems, billing } = await computeBotInvoiceBilling(admin, { lineItems, applyCardFee, taxable })
    const allLineItems: InvoiceLineItem[] = [...lineItems, ...otherLineItems]
    const invoiceTotal = allLineItems.reduce((sum, li) => sum + li.amount, 0)
    const before = { amount: Number(invoice.amount) || 0, line_items: invoice.line_items }

    // An existing Pay Now link was generated for the OLD amount - never
    // refreshed/recreated here (bots may never touch Stripe/Square), only
    // invalidated so the admin UI falls back to "no link yet" instead of a
    // button that would charge the wrong total. Never touched once paid
    // (already excluded above) or if there's no link to begin with.
    const clearStalePaymentLink = !!(invoice.square_payment_link_url || invoice.stripe_payment_link_url)

    const { error: updateError } = await admin
      .from('invoices')
      .update({
        line_items: allLineItems,
        amount: invoiceTotal,
        sales_tax_rate: billing.taxRatePercent,
        sales_tax_amount: billing.taxAmount,
        card_surcharge_amount: billing.surchargeAmount,
        labor_type: billing.laborType,
        notes,
        ...(clearStalePaymentLink
          ? { square_payment_link_id: null, square_order_id: null, square_payment_link_url: null, stripe_checkout_session_id: null, stripe_payment_link_url: null }
          : {}),
      })
      .eq('id', invoice.id)
    if (updateError) return jsonError(500, `Could not save changes: ${updateError.message}`)

    const payments: InvoicePaymentRecord[] = (invoice.invoice_payments || []).map(p => ({
      amount: Number(p.amount) || 0,
      method: p.method,
      paidOn: p.paid_on,
      note: p.note,
    }))
    const balance = computeBalance(invoiceTotal, payments)
    const { customer, unit } = await loadPdfContext(admin, invoice)
    const logoUrl = new URL('/images/logo.png', request.url).toString()
    const { pdfUrl, error: pdfError } = await renderAndUploadInvoicePdf(admin, {
      invoiceId: invoice.id as string,
      invoiceNumber: invoice.invoice_number as string,
      invoiceDate: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      customer,
      unit,
      partsLineItems: lineItems,
      laborLineItems: [],
      otherLineItems,
      logoUrl,
      laborOnlyNote: billing.laborOnlyNote,
      showCardSurchargeDisclosure: !!billing.surchargeLine,
      notes,
      payments: payments.length > 0 ? payments : undefined,
      balanceDue: payments.length > 0 ? balance : null,
    })

    await logBotAction(admin, {
      botName: caller,
      action: 'edit_invoice',
      endpoint: 'PATCH /api/bot/invoices/:number',
      targetTable: 'invoices',
      targetId: invoice.id as string,
      outcome: 'success',
      detail: { before, after: { amount: invoiceTotal, line_items: allLineItems } },
    })

    return NextResponse.json({
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      status: invoice.status,
      amount: invoiceTotal,
      line_items: allLineItems,
      balance,
      pdf_url: pdfUrl,
      pdf_upload_error: pdfError,
    })
  })
}
