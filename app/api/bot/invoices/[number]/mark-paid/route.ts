import { NextRequest, NextResponse } from 'next/server'
import { withInvoiceBotAuth, jsonError } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import { classifyStoredLineItems, computeBalance, loadPdfContext, renderAndUploadInvoicePdf } from '@/lib/bot/invoiceService'
import type { InvoiceLineItem } from '@/lib/invoicePdf'

// POST /api/bot/invoices/:number/mark-paid - same write the admin UI's
// MarkPaidToggle/toggleManualPaid action does (paid_at = now(), paid_via =
// 'manual') - for a payment taken some way this API doesn't itemize (e.g.
// tap-to-pay in person) rather than a tracked invoice_payments row. No
// email, no payment link - nothing Resend/Stripe/Square related.
export async function POST(request: NextRequest, { params }: { params: Promise<{ number: string }> }) {
  const { number } = await params
  return withInvoiceBotAuth(request, 'POST /api/bot/invoices/:number/mark-paid', async ({ admin, caller }) => {
    const { data: invoice, error: loadError } = await admin
      .from('invoices')
      .select(
        'id, invoice_number, unit_id, customer_id, customer_name, customer_email, unit_model, unit_serial, amount, line_items, paid_at, notes, invoice_payments(amount, method, paid_on, note)'
      )
      .eq('invoice_number', number)
      .maybeSingle()
    if (loadError) return jsonError(500, loadError.message)
    if (!invoice) return jsonError(404, 'Invoice not found')
    if (invoice.paid_at) return jsonError(409, 'Already marked paid.')

    const paidAt = new Date().toISOString()
    const { error: updateError } = await admin
      .from('invoices')
      .update({ paid_at: paidAt, paid_via: 'manual' })
      .eq('id', invoice.id)
    if (updateError) return jsonError(500, `Could not mark paid: ${updateError.message}`)

    const payments = (invoice.invoice_payments || []).map(p => ({
      amount: Number(p.amount) || 0,
      method: p.method,
      paidOn: p.paid_on,
      note: p.note,
    }))
    const { partsLineItems, laborLineItems, otherLineItems } = classifyStoredLineItems((invoice.line_items || []) as InvoiceLineItem[])
    const { customer, unit } = await loadPdfContext(admin, invoice)
    const logoUrl = new URL('/images/logo.png', request.url).toString()
    const { pdfUrl, error: pdfError } = await renderAndUploadInvoicePdf(admin, {
      invoiceId: invoice.id as string,
      invoiceNumber: invoice.invoice_number as string,
      invoiceDate: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      customer,
      unit,
      partsLineItems,
      laborLineItems,
      otherLineItems,
      logoUrl,
      laborOnlyNote: partsLineItems.length === 0,
      showCardSurchargeDisclosure: otherLineItems.some(li => li.description === 'Card Processing Fee (3%)'),
      notes: invoice.notes,
      payments: payments.length > 0 ? payments : undefined,
      balanceDue: 0,
    })

    await logBotAction(admin, {
      botName: caller,
      action: 'mark_paid',
      endpoint: 'POST /api/bot/invoices/:number/mark-paid',
      targetTable: 'invoices',
      targetId: invoice.id as string,
      outcome: 'success',
      detail: {
        before: { paid: false, balance: computeBalance(Number(invoice.amount) || 0, payments) },
        after: { paid: true, paid_via: 'manual', paid_at: paidAt },
      },
    })

    return NextResponse.json({
      invoice_number: invoice.invoice_number,
      paid: true,
      paid_at: paidAt,
      paid_via: 'manual',
      pdf_url: pdfUrl,
      pdf_upload_error: pdfError,
    })
  })
}
