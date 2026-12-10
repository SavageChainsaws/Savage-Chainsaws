import { NextRequest, NextResponse } from 'next/server'
import { withInvoiceBotAuth, jsonError, deniedError, auditLabel } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import { getInvoiceBalance } from '@/lib/billing'
import { classifyStoredLineItems, loadPdfContext, renderAndUploadInvoicePdf } from '@/lib/bot/invoiceService'
import type { InvoiceLineItem } from '@/lib/invoicePdf'

const ENDPOINT = 'POST /api/bot/invoices/:number/mark-paid'

// POST /api/bot/invoices/:number/mark-paid - same write the admin UI's
// MarkPaidToggle/toggleManualPaid action does (paid_at = now(), paid_via =
// 'manual') - for a payment taken some way this API doesn't itemize (e.g.
// tap-to-pay in person), rather than a tracked invoice_payments row. No
// email, no payment link - nothing Resend/Stripe/Square related.
export async function POST(request: NextRequest, { params }: { params: Promise<{ number: string }> }) {
  const { number } = await params
  return withInvoiceBotAuth(request, ENDPOINT, async ({ admin, caller }) => {
    const { data: invoice, error: loadError } = await admin
      .from('invoices')
      .select(
        'id, invoice_number, unit_id, customer_id, customer_name, customer_email, unit_model, unit_serial, amount, line_items, paid_at, archived_at, notes, created_at, invoice_payments(amount, method, paid_on, note)'
      )
      .eq('invoice_number', number)
      .maybeSingle()
    if (loadError) return jsonError(500, loadError.message)
    if (!invoice) {
      return deniedError(admin, caller, { action: 'mark_paid', endpoint: ENDPOINT, status: 404, error: 'Invoice not found.', reason: 'invoice_not_found', detail: { invoice_number: number } })
    }
    if (invoice.archived_at) {
      return deniedError(admin, caller, { action: 'mark_paid', endpoint: ENDPOINT, status: 409, error: 'This invoice is archived.', reason: 'invoice_archived', targetTable: 'invoices', targetId: invoice.id })
    }
    if (invoice.paid_at) {
      return deniedError(admin, caller, { action: 'mark_paid', endpoint: ENDPOINT, status: 409, error: 'Already marked paid.', reason: 'invoice_already_paid', targetTable: 'invoices', targetId: invoice.id })
    }

    const amount = Number(invoice.amount) || 0
    const payments = (invoice.invoice_payments || []).map(p => ({ amount: Number(p.amount) || 0, method: p.method, paidOn: p.paid_on, note: p.note }))
    const balanceBefore = getInvoiceBalance(amount, payments, invoice.paid_at)

    const paidAt = new Date().toISOString()
    const { error: updateError } = await admin
      .from('invoices')
      .update({ paid_at: paidAt, paid_via: 'manual' })
      .eq('id', invoice.id)
    if (updateError) {
      await logBotAction(admin, { botName: auditLabel(caller), action: 'mark_paid', endpoint: ENDPOINT, targetTable: 'invoices', targetId: invoice.id, outcome: 'error', detail: { message: updateError.message } })
      return jsonError(500, `Could not mark paid: ${updateError.message}`)
    }

    const { partsLineItems, laborLineItems, otherLineItems } = classifyStoredLineItems((invoice.line_items || []) as InvoiceLineItem[])
    const { customer, unit } = await loadPdfContext(admin, invoice)
    const logoUrl = new URL('/images/logo.png', request.url).toString()
    const { pdfUrl, error: pdfError } = await renderAndUploadInvoicePdf(admin, {
      invoiceId: invoice.id as string,
      invoiceNumber: invoice.invoice_number as string,
      // Original issue date (invoice.created_at), not today - see
      // docs/bot-api.md. Marking paid doesn't make this a new invoice.
      invoiceDate: new Date(invoice.created_at as string).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      customer,
      unit,
      partsLineItems,
      laborLineItems,
      otherLineItems,
      logoUrl,
      laborOnlyNote: partsLineItems.length === 0,
      showCardSurchargeDisclosure: otherLineItems.some(li => li.description === 'Card Processing Fee (3%)'),
      notes: invoice.notes,
      // Real balance math, not just a flat 0 - if there were prior tracked
      // payments, they still show in the Payments Received box; the PDF's
      // Balance Due is $0 because this write is what just closed the gap
      // between the amount already on file and this invoice's total.
      payments: payments.length > 0 ? payments : undefined,
      balanceDue: 0,
    })

    await logBotAction(admin, {
      botName: auditLabel(caller),
      action: 'mark_paid',
      endpoint: ENDPOINT,
      targetTable: 'invoices',
      targetId: invoice.id as string,
      outcome: 'success',
      detail: { before: { paid: false, balance: balanceBefore }, after: { paid: true, paid_via: 'manual', paid_at: paidAt, balance: 0 } },
    })

    return NextResponse.json({
      invoice_number: invoice.invoice_number,
      paid: true,
      paid_at: paidAt,
      paid_via: 'manual',
      balance: 0,
      pdf_url: pdfUrl,
      pdf_upload_error: pdfError,
    })
  })
}
