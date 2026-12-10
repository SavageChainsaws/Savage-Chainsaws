import { NextRequest, NextResponse } from 'next/server'
import { withInvoiceBotAuth, jsonError, deniedError, auditLabel } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import { getInvoiceBalance } from '@/lib/billing'
import {
  validateAndBuildLineItems,
  computeBotInvoiceBilling,
  normalizeCustomerEmail,
  renderAndUploadInvoicePdf,
} from '@/lib/bot/invoiceService'
import type { InvoiceLineItem } from '@/lib/invoicePdf'

const ENDPOINT_GET = 'GET /api/bot/invoices'
const ENDPOINT_POST = 'POST /api/bot/invoices'

type InvoiceRow = {
  id: string
  invoice_number: string | null
  customer_id: string | null
  customer_name: string | null
  amount: string | number | null
  status: string | null
  line_items: InvoiceLineItem[] | null
  paid_at: string | null
  due_date: string | null
  created_at: string
  invoice_payments: { amount: string | number; method: string; paid_on: string; note: string | null }[] | null
}

function toListItem(row: InvoiceRow) {
  const amount = Number(row.amount) || 0
  const payments = (row.invoice_payments || []).map(p => ({ amount: Number(p.amount) || 0, method: p.method, paid_on: p.paid_on, note: p.note }))
  const balance = getInvoiceBalance(amount, payments, row.paid_at)
  return {
    id: row.id,
    invoice_number: row.invoice_number,
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    status: row.status,
    amount,
    line_items: row.line_items,
    paid: !!row.paid_at,
    paid_at: row.paid_at,
    due_date: row.due_date,
    created_at: row.created_at,
    payments,
    balance,
  }
}

// GET /api/bot/invoices?customer_id=&status= - list invoices with totals,
// paid status, and the running balance (amount minus everything recorded
// in invoice_payments). See POST below for creation.
export async function GET(request: NextRequest) {
  return withInvoiceBotAuth(request, ENDPOINT_GET, async ({ admin, caller }) => {
    const params = new URL(request.url).searchParams
    const customerId = params.get('customer_id')
    const status = params.get('status')

    let query = admin
      .from('invoices')
      .select('id, invoice_number, customer_id, customer_name, amount, status, line_items, paid_at, due_date, created_at, invoice_payments(amount, method, paid_on, note)')
      .order('created_at', { ascending: false })
      .limit(100)
    if (customerId) query = query.eq('customer_id', customerId)
    if (status) query = query.eq('status', status)

    const { data, error } = await query
    if (error) return jsonError(500, error.message)

    await logBotAction(admin, { botName: auditLabel(caller), action: 'list_invoices', endpoint: ENDPOINT_GET, outcome: 'success', detail: { count: (data || []).length } })

    return NextResponse.json({ invoices: (data || []).map(row => toListItem(row as unknown as InvoiceRow)) })
  })
}

// POST /api/bot/invoices - creates a DRAFT invoice (status is always
// 'draft', never 'sent' - a human still has to review and send it from the
// admin UI; see docs/bot-api.md and hard rule #3 in the task this shipped
// for). Follows the same billing code path as the admin "custom invoice"
// flow (app/api/invoice/custom/route.ts): next_invoice_number(), the shop's
// FL sales-tax rate, the 3% card-fee toggle, and a rendered+uploaded PDF -
// just with a flat line_items body instead of a Parts/Labor form.
export async function POST(request: NextRequest) {
  return withInvoiceBotAuth(request, ENDPOINT_POST, async ({ admin, caller }) => {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return deniedError(admin, caller, { action: 'create_invoice', endpoint: ENDPOINT_POST, status: 400, error: 'Invalid JSON body', reason: 'invalid_body' })
    }

    const customerId = (body.customer_id || '').trim()
    const applyCardFee = body.apply_card_fee !== false
    const taxable = body.taxable !== false
    const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null

    if (!customerId) {
      return deniedError(admin, caller, { action: 'create_invoice', endpoint: ENDPOINT_POST, status: 400, error: 'Missing customer_id', reason: 'missing_customer_id' })
    }
    const validated = validateAndBuildLineItems(body.line_items)
    if (!validated.ok) {
      return deniedError(admin, caller, { action: 'create_invoice', endpoint: ENDPOINT_POST, status: 400, error: validated.error, reason: 'invalid_line_items' })
    }
    const lineItems = validated.items

    const { data: customer } = await admin
      .from('customers')
      .select('name, email, phone, logo_url, brand_color')
      .eq('id', customerId)
      .maybeSingle()
    if (!customer) {
      return deniedError(admin, caller, { action: 'create_invoice', endpoint: ENDPOINT_POST, status: 404, error: 'Customer not found', reason: 'customer_not_found', detail: { customer_id: customerId } })
    }

    const { data: invoiceNumber, error: numberError } = await admin.rpc('next_invoice_number')
    if (numberError || !invoiceNumber) return jsonError(500, 'Could not generate an invoice number. Try again.')

    const { otherLineItems, billing } = await computeBotInvoiceBilling(admin, { lineItems, applyCardFee, taxable })
    const allLineItems = [...lineItems, ...otherLineItems]
    const invoiceTotal = allLineItems.reduce((sum, li) => sum + li.amount, 0)
    const now = new Date()

    const { data: invoiceRow, error: insertError } = await admin
      .from('invoices')
      .insert({
        customer_id: customerId,
        customer_name: customer.name,
        customer_email: normalizeCustomerEmail(customer.email),
        invoice_number: invoiceNumber,
        line_items: allLineItems,
        amount: invoiceTotal,
        description: `Invoice ${invoiceNumber}`,
        status: 'draft',
        sales_tax_rate: billing.taxRatePercent,
        sales_tax_amount: billing.taxAmount,
        card_surcharge_amount: billing.surchargeAmount,
        labor_type: billing.laborType,
        notes,
      })
      .select('id')
      .single()

    if (insertError || !invoiceRow?.id) {
      return jsonError(500, `Could not create invoice record${insertError ? `: ${insertError.message}` : ''}`)
    }

    const logoUrl = new URL('/images/logo.png', request.url).toString()
    const { pdfUrl, error: pdfError } = await renderAndUploadInvoicePdf(admin, {
      invoiceId: invoiceRow.id as string,
      invoiceNumber,
      invoiceDate: now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      customer: {
        name: customer.name,
        email: normalizeCustomerEmail(customer.email),
        phone: customer.phone ?? null,
        logoUrl: customer.logo_url ?? null,
        brandColor: customer.brand_color ?? null,
      },
      unit: null,
      partsLineItems: lineItems,
      laborLineItems: [],
      otherLineItems,
      logoUrl,
      laborOnlyNote: billing.laborOnlyNote,
      showCardSurchargeDisclosure: !!billing.surchargeLine,
      notes,
    })

    await logBotAction(admin, {
      botName: auditLabel(caller),
      action: 'create_invoice',
      endpoint: ENDPOINT_POST,
      targetTable: 'invoices',
      targetId: invoiceRow.id as string,
      outcome: 'success',
      detail: { before: null, after: { invoice_number: invoiceNumber, amount: invoiceTotal, status: 'draft' } },
    })

    return NextResponse.json({
      id: invoiceRow.id,
      invoice_number: invoiceNumber,
      status: 'draft',
      amount: invoiceTotal,
      line_items: allLineItems,
      pdf_url: pdfUrl,
      pdf_upload_error: pdfError,
    }, { status: 201 })
  })
}
