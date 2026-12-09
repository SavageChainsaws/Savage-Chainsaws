import { NextRequest, NextResponse } from 'next/server'
import { withInvoiceBotAuth, jsonError } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import {
  classifyStoredLineItems,
  computeBalance,
  loadPdfContext,
  renderAndUploadInvoicePdf,
  type InvoicePaymentRecord,
} from '@/lib/bot/invoiceService'
import type { InvoiceLineItem } from '@/lib/invoicePdf'

const ALLOWED_METHODS = ['Apple Cash', 'Zelle', 'Cash', 'Check'] as const

// POST /api/bot/invoices/:number/payments - records a real payment row
// (invoice_payments), never a negative line item (see the migration this
// shipped with - that was the old convention, and it's exactly what made
// SC-0055's own `amount` silently stop meaning "the invoice's real total").
// Line items, tax, and the card fee are never recalculated because of a
// payment - this only ever touches the balance side of the ledger. Once
// amount - sum(payments) rounds to zero, this does the same paid_at/
// paid_via='manual' write toggleManualPaid does - no email, no payment
// link, nothing Resend/Stripe/Square related (hard rule #3).
export async function POST(request: NextRequest, { params }: { params: Promise<{ number: string }> }) {
  const { number } = await params
  return withInvoiceBotAuth(request, 'POST /api/bot/invoices/:number/payments', async ({ admin, caller }) => {
    const { data: invoice, error: loadError } = await admin
      .from('invoices')
      .select(
        'id, invoice_number, unit_id, customer_id, customer_name, customer_email, unit_model, unit_serial, amount, status, line_items, paid_at, notes, invoice_payments(amount, method, paid_on, note)'
      )
      .eq('invoice_number', number)
      .maybeSingle()
    if (loadError) return jsonError(500, loadError.message)
    if (!invoice) return jsonError(404, 'Invoice not found')
    if (invoice.paid_at) return jsonError(409, 'This invoice is already marked paid.')

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') return jsonError(400, 'Invalid JSON body')

    const amount = Number(body.amount)
    const method = body.method
    const date = (body.date || '').trim()
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null

    if (!Number.isFinite(amount) || amount <= 0) return jsonError(400, 'amount must be a positive number')
    if (!ALLOWED_METHODS.includes(method)) return jsonError(400, `method must be one of: ${ALLOWED_METHODS.join(', ')}`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return jsonError(400, 'date must be an ISO date (YYYY-MM-DD)')

    const { data: paymentRow, error: insertError } = await admin
      .from('invoice_payments')
      .insert({ invoice_id: invoice.id, amount, method, paid_on: date, note, created_by: caller })
      .select('id, amount, method, paid_on, note')
      .single()
    if (insertError || !paymentRow) return jsonError(500, `Could not record payment${insertError ? `: ${insertError.message}` : ''}`)

    const existingPayments: InvoicePaymentRecord[] = (invoice.invoice_payments || []).map(p => ({
      amount: Number(p.amount) || 0,
      method: p.method,
      paidOn: p.paid_on,
      note: p.note,
    }))
    const allPayments = [...existingPayments, { amount, method, paidOn: date, note }]
    const invoiceAmount = Number(invoice.amount) || 0
    const balance = computeBalance(invoiceAmount, allPayments)
    const justPaidInFull = balance <= 0

    if (justPaidInFull) {
      await admin.from('invoices').update({ paid_at: new Date().toISOString(), paid_via: 'manual' }).eq('id', invoice.id)
    }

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
      payments: allPayments,
      balanceDue: Math.max(balance, 0),
    })

    await logBotAction(admin, {
      botName: caller,
      action: 'record_payment',
      endpoint: 'POST /api/bot/invoices/:number/payments',
      targetTable: 'invoice_payments',
      targetId: paymentRow.id as string,
      outcome: 'success',
      detail: {
        before: { balance: computeBalance(invoiceAmount, existingPayments), paid: false },
        after: { payment: { amount, method, date, note }, balance: Math.max(balance, 0), paid: justPaidInFull },
      },
    })

    return NextResponse.json({
      invoice_number: invoice.invoice_number,
      payment: { id: paymentRow.id, amount, method, date, note },
      balance: Math.max(balance, 0),
      paid: justPaidInFull,
      pdf_url: pdfUrl,
      pdf_upload_error: pdfError,
    }, { status: 201 })
  })
}
