import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { withInvoiceBotAuth, jsonError, deniedError, auditLabel } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import { getInvoiceBalance } from '@/lib/billing'
import {
  validateAndBuildLineItems,
  computeBotInvoiceBilling,
  loadPdfContext,
  renderAndUploadInvoicePdf,
  type InvoicePaymentRecord,
} from '@/lib/bot/invoiceService'
import type { InvoiceLineItem } from '@/lib/invoicePdf'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>
type RouteParams = { params: Promise<{ number: string }> }
const ENDPOINT_GET = 'GET /api/bot/invoices/:number'
const ENDPOINT_PATCH = 'PATCH /api/bot/invoices/:number'

async function loadInvoiceByNumber(admin: AdminClient, invoiceNumber: string) {
  return admin
    .from('invoices')
    .select(
      'id, invoice_number, unit_id, customer_id, customer_name, customer_email, unit_model, unit_serial, amount, status, line_items, paid_at, paid_via, sent_at, archived_at, due_date, notes, created_at, square_payment_link_url, stripe_payment_link_url, invoice_payments(amount, method, paid_on, note)'
    )
    .eq('invoice_number', invoiceNumber)
    .maybeSingle()
}

// GET /api/bot/invoices/:number - one invoice (e.g. SC-0061) with its line
// items, totals, paid status, payments on file, and the running balance.
export async function GET(request: NextRequest, { params }: RouteParams) {
  const { number } = await params
  return withInvoiceBotAuth(request, ENDPOINT_GET, async ({ admin, caller }) => {
    const { data: invoice, error } = await loadInvoiceByNumber(admin, number)
    if (error) return jsonError(500, error.message)
    if (!invoice) {
      return deniedError(admin, caller, { action: 'get_invoice', endpoint: ENDPOINT_GET, status: 404, error: 'Invoice not found.', reason: 'invoice_not_found', detail: { invoice_number: number } })
    }

    const payments = (invoice.invoice_payments || []).map(p => ({ amount: Number(p.amount) || 0, method: p.method, paid_on: p.paid_on, note: p.note }))
    const amount = Number(invoice.amount) || 0
    const balance = getInvoiceBalance(amount, payments, invoice.paid_at)

    await logBotAction(admin, { botName: auditLabel(caller), action: 'get_invoice', endpoint: ENDPOINT_GET, targetTable: 'invoices', targetId: invoice.id as string, outcome: 'success' })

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
// partial patch of individual fields. Only allowed while status='draft' AND
// sent_at IS NULL - the same gate lib/bot/rules.ts's forbiddenInvoicePatchReason
// enforces for the older bot_tokens system ("not a draft, OR a draft that's
// already been emailed, is no longer the bot's to touch"), not merely
// "not paid/archived" - a `sent` invoice (even an unpaid one) is Jesse's
// from that point on.
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const { number } = await params
  return withInvoiceBotAuth(request, ENDPOINT_PATCH, async ({ admin, caller }) => {
    const { data: invoice, error: loadError } = await loadInvoiceByNumber(admin, number)
    if (loadError) return jsonError(500, loadError.message)
    if (!invoice) {
      return deniedError(admin, caller, { action: 'edit_invoice', endpoint: ENDPOINT_PATCH, status: 404, error: 'Invoice not found.', reason: 'invoice_not_found', detail: { invoice_number: number } })
    }
    if (invoice.status !== 'draft' || invoice.sent_at) {
      return deniedError(admin, caller, {
        action: 'edit_invoice', endpoint: ENDPOINT_PATCH, status: 409,
        error: 'Only a draft invoice that has not been sent/emailed yet can be edited through this API.',
        reason: 'not_an_editable_draft', targetTable: 'invoices', targetId: invoice.id,
        detail: { status: invoice.status, sent_at: invoice.sent_at },
      })
    }
    // archived_at/paid_at are already unreachable for a true draft that's
    // never been sent, but checked anyway - belt and suspenders against a
    // future change to how those get set.
    if (invoice.archived_at || invoice.paid_at) {
      return deniedError(admin, caller, { action: 'edit_invoice', endpoint: ENDPOINT_PATCH, status: 409, error: 'This invoice can no longer be edited.', reason: 'not_an_editable_draft', targetTable: 'invoices', targetId: invoice.id })
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return deniedError(admin, caller, { action: 'edit_invoice', endpoint: ENDPOINT_PATCH, status: 400, error: 'Invalid JSON body', reason: 'invalid_body', targetTable: 'invoices', targetId: invoice.id })
    }

    const validated = validateAndBuildLineItems(body.line_items)
    if (!validated.ok) {
      return deniedError(admin, caller, { action: 'edit_invoice', endpoint: ENDPOINT_PATCH, status: 400, error: validated.error, reason: 'invalid_line_items', targetTable: 'invoices', targetId: invoice.id })
    }
    const lineItems = validated.items
    const applyCardFee = body.apply_card_fee !== false
    const taxable = body.taxable !== false
    // notes is left untouched (keeps whatever's already on the invoice)
    // when the key is omitted entirely - only an explicit string (or
    // explicit null/empty, which clears it) changes it. Previously this
    // always overwrote notes to null on every PATCH that didn't repeat it,
    // silently erasing anything already there.
    const notes = 'notes' in body
      ? (typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null)
      : invoice.notes

    const { otherLineItems, billing } = await computeBotInvoiceBilling(admin, { lineItems, applyCardFee, taxable })
    const allLineItems: InvoiceLineItem[] = [...lineItems, ...otherLineItems]
    const invoiceTotal = allLineItems.reduce((sum, li) => sum + li.amount, 0)
    const before = { amount: Number(invoice.amount) || 0, line_items: invoice.line_items }

    const payments: InvoicePaymentRecord[] = (invoice.invoice_payments || []).map(p => ({ amount: Number(p.amount) || 0, method: p.method, paidOn: p.paid_on, note: p.note }))
    const balance = getInvoiceBalance(invoiceTotal, payments, invoice.paid_at)
    const nowPaid = balance <= 0 && payments.length > 0

    // An existing Pay Now link was generated for the OLD amount - never
    // refreshed/recreated here (bots may never touch Stripe/Square), only
    // invalidated so the admin UI falls back to "no link yet" instead of a
    // button that would charge the wrong total.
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
        // Editing a draft could, in principle, bring the total down to or
        // below whatever's already been recorded in invoice_payments
        // (unusual for a still-unsent draft, but not impossible if a
        // payment was recorded against it before it was ever sent) - same
        // write toggleManualPaid does by hand, no email either way.
        ...(nowPaid ? { paid_at: new Date().toISOString(), paid_via: 'manual' } : {}),
        ...(clearStalePaymentLink
          ? { square_payment_link_id: null, square_order_id: null, square_payment_link_url: null, stripe_checkout_session_id: null, stripe_payment_link_url: null }
          : {}),
      })
      .eq('id', invoice.id)
    if (updateError) {
      await logBotAction(admin, { botName: auditLabel(caller), action: 'edit_invoice', endpoint: ENDPOINT_PATCH, targetTable: 'invoices', targetId: invoice.id, outcome: 'error', detail: { message: updateError.message } })
      return jsonError(500, `Could not save changes: ${updateError.message}`)
    }

    const { customer, unit } = await loadPdfContext(admin, invoice)
    const logoUrl = new URL('/images/logo.png', request.url).toString()
    const { pdfUrl, error: pdfError } = await renderAndUploadInvoicePdf(admin, {
      invoiceId: invoice.id as string,
      invoiceNumber: invoice.invoice_number as string,
      // Original issue date (invoice.created_at), not today - editing a
      // draft doesn't change when it was first created.
      invoiceDate: new Date(invoice.created_at as string).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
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
      balanceDue: payments.length > 0 ? Math.max(balance, 0) : null,
    })

    await logBotAction(admin, {
      botName: auditLabel(caller),
      action: 'edit_invoice',
      endpoint: ENDPOINT_PATCH,
      targetTable: 'invoices',
      targetId: invoice.id as string,
      outcome: 'success',
      detail: { before, after: { amount: invoiceTotal, line_items: allLineItems, paid: nowPaid } },
    })

    return NextResponse.json({
      id: invoice.id,
      invoice_number: invoice.invoice_number,
      status: invoice.status,
      amount: invoiceTotal,
      line_items: allLineItems,
      balance,
      paid: nowPaid,
      pdf_url: pdfUrl,
      pdf_upload_error: pdfError,
    })
  })
}
