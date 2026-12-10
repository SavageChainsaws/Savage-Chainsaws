import { NextRequest, NextResponse } from 'next/server'
import { withInvoiceBotAuth, jsonError, deniedError, auditLabel } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import { hasAtMostTwoDecimals, roundToCents } from '@/lib/billing'
import { classifyStoredLineItems, loadPdfContext, renderAndUploadInvoicePdf } from '@/lib/bot/invoiceService'
import type { InvoiceLineItem } from '@/lib/invoicePdf'

const ALLOWED_METHODS = ['Apple Cash', 'Zelle', 'Cash', 'Check'] as const
const ENDPOINT = 'POST /api/bot/invoices/:number/payments'

// POST /api/bot/invoices/:number/payments - records a real payment row
// (invoice_payments), never a negative line item (see the migration this
// shipped with - that was the old convention, and it's exactly what made
// SC-0055's own `amount` silently stop meaning "the invoice's real total").
// Line items, tax, and the card fee are never recalculated because of a
// payment - this only ever touches the balance side of the ledger.
//
// Everything that decides whether this payment is actually allowed
// (archived? already paid? does it fit within the balance? is this a
// replay of an already-recorded Idempotency-Key? a likely accidental
// double-submit?) happens inside record_invoice_payment(), one Postgres
// function that locks the invoice row (SELECT ... FOR UPDATE) for the
// whole decision - see supabase/migrations/20261210000000_harden_bot_
// invoice_api.sql (NOT YET APPLIED to production - this endpoint will 500
// with a clear message until Jesse approves running it).
export async function POST(request: NextRequest, { params }: { params: Promise<{ number: string }> }) {
  const { number } = await params
  return withInvoiceBotAuth(request, ENDPOINT, async ({ admin, caller }) => {
    const { data: invoice, error: loadError } = await admin
      .from('invoices')
      .select('id, invoice_number, unit_id, customer_id, customer_name, customer_email, unit_model, unit_serial, amount, line_items, notes, created_at')
      .eq('invoice_number', number)
      .maybeSingle()
    if (loadError) return jsonError(500, loadError.message)
    if (!invoice) {
      return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 404, error: 'Invoice not found.', reason: 'invoice_not_found', detail: { invoice_number: number } })
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 400, error: 'Invalid JSON body', reason: 'invalid_body', targetTable: 'invoices', targetId: invoice.id })
    }

    const rawAmount = Number(body.amount)
    const method = body.method
    const date = (body.date || '').trim()
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null
    const allowOverpayment = body.allow_overpayment === true
    const force = body.force === true
    const idempotencyKey = (request.headers.get('idempotency-key') || '').trim() || null

    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 400, error: 'amount must be a positive number', reason: 'invalid_amount', targetTable: 'invoices', targetId: invoice.id })
    }
    if (!hasAtMostTwoDecimals(rawAmount)) {
      return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 400, error: 'amount can have at most 2 decimal places', reason: 'amount_too_precise', targetTable: 'invoices', targetId: invoice.id })
    }
    const amount = roundToCents(rawAmount)
    if (!ALLOWED_METHODS.includes(method)) {
      return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 400, error: `method must be one of: ${ALLOWED_METHODS.join(', ')}`, reason: 'invalid_method', targetTable: 'invoices', targetId: invoice.id })
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 400, error: 'date must be an ISO date (YYYY-MM-DD)', reason: 'invalid_date', targetTable: 'invoices', targetId: invoice.id })
    }

    const { data: rpcRows, error: rpcError } = await admin.rpc('record_invoice_payment', {
      p_invoice_id: invoice.id,
      p_amount: amount,
      p_method: method,
      p_paid_on: date,
      p_note: note,
      p_created_by: caller,
      p_idempotency_key: idempotencyKey,
      p_allow_overpayment: allowOverpayment,
      p_force: force,
    })

    if (rpcError) {
      const msg = rpcError.message || ''
      if (msg.includes('record_invoice_payment') && (msg.includes('does not exist') || rpcError.code === '42883')) {
        return jsonError(500, 'This endpoint needs a database migration (20261210000000_harden_bot_invoice_api.sql) that has not been applied to this database yet - ask Jesse.')
      }
      if (msg === 'invoice_archived') {
        return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 409, error: 'This invoice is archived and cannot accept payments.', reason: 'invoice_archived', targetTable: 'invoices', targetId: invoice.id })
      }
      if (msg === 'invoice_already_paid') {
        return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 409, error: 'This invoice is already marked paid.', reason: 'invoice_already_paid', targetTable: 'invoices', targetId: invoice.id })
      }
      if (msg === 'duplicate_payment') {
        return deniedError(admin, caller, {
          action: 'record_payment', endpoint: ENDPOINT, status: 409,
          error: 'A matching payment (same invoice/amount/method/date) was already recorded in the last 10 minutes. Pass force: true if this is genuinely a second, separate payment.',
          reason: 'duplicate_payment', targetTable: 'invoices', targetId: invoice.id,
        })
      }
      if (msg.startsWith('amount_exceeds_balance:')) {
        const balance = Number(msg.split(':')[1])
        return deniedError(admin, caller, {
          action: 'record_payment', endpoint: ENDPOINT, status: 409,
          error: `amount ($${amount.toFixed(2)}) exceeds the current balance ($${balance.toFixed(2)}). Pass allow_overpayment: true to record it anyway.`,
          reason: 'amount_exceeds_balance', targetTable: 'invoices', targetId: invoice.id, detail: { balance },
        })
      }
      if (msg === 'invoice_not_found') {
        return deniedError(admin, caller, { action: 'record_payment', endpoint: ENDPOINT, status: 404, error: 'Invoice not found.', reason: 'invoice_not_found', targetTable: 'invoices', targetId: invoice.id })
      }
      await logBotAction(admin, { botName: auditLabel(caller), action: 'record_payment', endpoint: ENDPOINT, targetTable: 'invoices', targetId: invoice.id, outcome: 'error', detail: { message: rpcError.message } })
      return jsonError(500, `Could not record payment: ${rpcError.message}`)
    }

    const result = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows
    if (!result) return jsonError(500, 'record_invoice_payment returned no result')

    await logBotAction(admin, {
      botName: auditLabel(caller),
      action: 'record_payment',
      endpoint: ENDPOINT,
      targetTable: 'invoice_payments',
      targetId: result.payment_id,
      outcome: 'success',
      detail: {
        replayed: result.replayed,
        payment: { amount, method, date, note },
        balance: result.balance,
        paid: result.paid,
      },
    })

    // Re-rendered from the invoice's own ORIGINAL date (created_at), not
    // today - this PDF documents when the invoice was issued, not when a
    // payment happened to land against it (see docs/bot-api.md).
    const { data: allPayments } = await admin
      .from('invoice_payments')
      .select('amount, method, paid_on, note')
      .eq('invoice_id', invoice.id)
      .order('paid_on')
    const payments = (allPayments || []).map(p => ({ amount: Number(p.amount) || 0, method: p.method, paidOn: p.paid_on, note: p.note }))

    const { partsLineItems, laborLineItems, otherLineItems } = classifyStoredLineItems((invoice.line_items || []) as InvoiceLineItem[])
    const { customer, unit } = await loadPdfContext(admin, invoice)
    const logoUrl = new URL('/images/logo.png', request.url).toString()
    const { pdfUrl, error: pdfError } = await renderAndUploadInvoicePdf(admin, {
      invoiceId: invoice.id as string,
      invoiceNumber: invoice.invoice_number as string,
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
      payments,
      // The PDF shows $0, never a negative "Balance Due", even if an
      // overpayment was explicitly allowed - the signed value (for an
      // overpayment credit) is still returned in the JSON response below.
      balanceDue: Math.max(result.balance, 0),
    })

    return NextResponse.json(
      {
        invoice_number: invoice.invoice_number,
        payment: { id: result.payment_id, amount: result.amount, method, date, note },
        // The TRUE balance, which can be negative if allow_overpayment was
        // used - callers that need a "never below zero" figure for display
        // should clamp this themselves, same as the PDF does above.
        balance: result.balance,
        paid: result.paid,
        replayed: result.replayed,
        pdf_url: pdfUrl,
        pdf_upload_error: pdfError,
      },
      { status: result.replayed ? 200 : 201, headers: result.replayed ? { 'Idempotent-Replay': 'true' } : undefined }
    )
  })
}
