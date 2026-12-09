'use server'

import { revalidatePath } from 'next/cache'
import { getSessionInfo } from '@/lib/supabase/server'
import { getDefaultTaxRatePercent } from '@/lib/billing'
import {
  buildDraftInvoiceContent,
  captureOrderHistory,
  prepareReorderDraft,
  supabaseOrderHistoryStore,
  type DraftLineInput,
  type LineKind,
} from '@/lib/orderHistory'

export type ReorderDraftState =
  | { ok: true; invoiceNumber: string; invoiceId: string }
  | { ok: false; error: string }
  | null

function textList(formData: FormData, name: string): string[] {
  return formData.getAll(name).map(value => String(value))
}

// Saves a new draft invoice from the reorder form. Does not email, text,
// upload a PDF, or create a Stripe/Square payment link, and does not update
// any existing invoice. Part numbers posted with the form are stored on the
// internal order history only.
export async function saveReorderDraft(
  _prev: ReorderDraftState,
  formData: FormData
): Promise<ReorderDraftState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) return { ok: false, error: 'Not authorized' }

  // Fail before next_invoice_number() if the history tables are not there
  // yet, so a preview of this page cannot mint a real invoice number or
  // insert a draft into production ahead of the migration.
  const { error: historyError } = await supabase.from('customer_orders').select('id').limit(1)
  if (historyError) {
    return { ok: false, error: 'Order history is not in the database yet. Apply the migration, then try again. Nothing was saved.' }
  }

  const customerId = String(formData.get('customer_id') || '').trim()
  if (!customerId) {
    return { ok: false, error: 'This order is not linked to a customer, so a draft cannot be filed under them.' }
  }

  const descriptions = textList(formData, 'line_description')
  const quantities = textList(formData, 'line_quantity')
  const prices = textList(formData, 'line_price')
  const partNumbers = textList(formData, 'line_part_number')
  const oems = textList(formData, 'line_oem_part_number')
  const kinds = textList(formData, 'line_kind')

  const inputs: DraftLineInput[] = descriptions
    .map((description, index) => {
      const priceText = (prices[index] || '').trim()
      const kind: LineKind = kinds[index] === 'labor' ? 'labor' : 'part'
      return {
        description,
        quantity: Number(quantities[index]),
        unitPrice: priceText === '' ? null : Number(priceText),
        partNumber: (partNumbers[index] || '').trim() || null,
        oemPartNumber: (oems[index] || '').trim() || null,
        kind,
      }
    })
    .filter(line => line.description.trim().length > 0 || line.partNumber)

  const prepared = prepareReorderDraft(inputs)
  if (!prepared.ok) return prepared

  const { data: customer, error: customerError } = await supabase
    .from('customers')
    .select('id, name, email')
    .eq('id', customerId)
    .maybeSingle()
  if (customerError || !customer) return { ok: false, error: 'Customer not found.' }

  const taxRate = await getDefaultTaxRatePercent(supabase)
  const draft = buildDraftInvoiceContent(prepared.lines, taxRate)
  if (draft.lineItems.some(line => /\brotary\b/i.test(line.description))) {
    return { ok: false, error: 'Supplier names cannot be saved onto an invoice.' }
  }

  const { data: invoiceNumber, error: numberError } = await supabase.rpc('next_invoice_number')
  if (numberError || !invoiceNumber) {
    return { ok: false, error: 'Could not generate an invoice number. Nothing was saved.' }
  }

  const { data: invoiceRow, error: insertError } = await supabase
    .from('invoices')
    .insert({
      customer_id: customerId,
      customer_name: customer.name,
      customer_email: customer.email,
      invoice_number: invoiceNumber,
      line_items: draft.lineItems,
      amount: draft.amount,
      description: `Invoice ${invoiceNumber}`,
      status: 'draft',
      sales_tax_rate: draft.salesTaxRate,
      sales_tax_amount: draft.salesTaxAmount,
      card_surcharge_amount: 0,
      labor_type: draft.laborType,
      notes: null,
      payment_plan_offered: false,
    })
    .select('id')
    .single()

  if (insertError || !invoiceRow) {
    return { ok: false, error: insertError?.message || 'Could not save the draft. Nothing was sent.' }
  }

  try {
    const captured = await captureOrderHistory(supabaseOrderHistoryStore(supabase), {
      customerId,
      customerName: customer.name,
      orderedAt: new Date().toISOString(),
      reference: invoiceNumber,
      invoiceId: invoiceRow.id,
      lines: prepared.lines.map((line, index) => ({
        productName: line.description,
        partNumber: inputs[index]?.partNumber ?? null,
        oemPartNumber: inputs[index]?.oemPartNumber ?? null,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        kind: line.kind,
      })),
    })
    if (captured.error) console.error('Order history capture failed after the draft was saved:', captured.error)
  } catch (err) {
    console.error('Order history capture failed after the draft was saved:', err)
  }

  revalidatePath('/reorder')
  revalidatePath('/invoices')
  return { ok: true, invoiceNumber, invoiceId: invoiceRow.id }
}
