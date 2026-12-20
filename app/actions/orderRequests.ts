'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { getSessionInfo } from '@/lib/supabase/server'
import { renderInvoicePdf } from '@/lib/invoicePdf'
import { computeInvoiceBilling, getDefaultTaxRatePercent, roundToCents } from '@/lib/billing'
import { isUpgradeSku } from '@/lib/orderPage/chainsawUpgradesShared'

type ActionState = { success: boolean; message: string } | null

// Review/decline/convert are the only admin actions on an order request -
// none of them ever touches a supplier, charges a customer, or sends
// anything (spec 7: "converting, declining and reviewing do nothing
// outside the app"). All three re-check isAdmin and write through the
// session-bound client (admin-only RLS on order_requests), same
// convention as every other admin server action in this app.
export async function reviewOrderRequestAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const id = (formData.get('id') as string) || ''
  if (!id) return { success: false, message: 'Missing order request id.' }

  const { error } = await supabase
    .from('order_requests')
    .update({ status: 'reviewed', reviewed_at: new Date().toISOString() })
    .eq('id', id)
    .in('status', ['new', 'reviewed'])
  if (error) return { success: false, message: error.message }

  revalidatePath('/bot-requests')
  revalidatePath(`/order-requests/${id}`)
  return { success: true, message: 'Marked reviewed.' }
}

export async function approveOrderRequestAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const id = (formData.get('id') as string) || ''
  if (!id) return { success: false, message: 'Missing order request id.' }

  const { error } = await supabase
    .from('order_requests')
    .update({ status: 'approved', reviewed_at: new Date().toISOString() })
    .eq('id', id)
    .in('status', ['new', 'reviewed', 'approved'])
  if (error) return { success: false, message: error.message }

  revalidatePath('/bot-requests')
  revalidatePath(`/order-requests/${id}`)
  return { success: true, message: 'Approved - OK to proceed. Nothing happens automatically; convert to a draft invoice when ready.' }
}

export async function declineOrderRequestAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const id = (formData.get('id') as string) || ''
  const adminNote = ((formData.get('admin_notes') as string) || '').trim() || null
  if (!id) return { success: false, message: 'Missing order request id.' }

  const { error } = await supabase
    .from('order_requests')
    .update({ status: 'declined', admin_notes: adminNote, decided_at: new Date().toISOString() })
    .eq('id', id)
    .neq('status', 'converted')
  if (error) return { success: false, message: error.message }

  revalidatePath('/bot-requests')
  revalidatePath(`/order-requests/${id}`)
  return { success: true, message: 'Declined.' }
}

// Builds a draft invoice through the same billing math every other admin
// invoice-creation path uses (lib/billing.ts's computeInvoiceBilling,
// next_invoice_number(), lib/invoicePdf.ts) - deliberately NOT
// lib/bot/invoiceService.ts's admin-CLIENT-typed helpers (those are typed
// against the service-role client a bot route gets from
// createAdminClient(), which is a structurally different type than the
// session-bound client an admin server action gets from getSessionInfo();
// see invoiceService.ts's own comment on why getDefaultTaxRatePercent is
// duplicated rather than shared for exactly this reason). Flagged here as
// a deviation from the request's literal wording, which suggested reusing
// that file - this reuses the SAME billing logic, just through the admin
// Create flow's own client, which every other admin-authored invoice in
// this app already goes through.
//
// Status is ALWAYS 'draft', sent_at is never set - matches the bot
// invoice API's own insert shape, and the hard prohibition that nothing
// in this feature auto-sends anything. card-fee default: this app has no
// stored default for include_card_surcharge; the one place a default
// exists is TaxAndSurchargeFields.tsx's defaultIncludeSurcharge = true for
// a brand-new invoice (verified by reading that component) - used here to
// match it exactly.
export async function convertOrderRequestToInvoiceAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const orderRequestId = (formData.get('id') as string) || ''
  if (!orderRequestId) return { success: false, message: 'Missing order request id.' }

  const { data: current } = await supabase
    .from('order_requests')
    .select('status, converted_invoice_id')
    .eq('id', orderRequestId)
    .maybeSingle()
  if (!current) return { success: false, message: 'Order request not found.' }
  if (current.converted_invoice_id) {
    redirect('/invoices')
  }
  if (current.status === 'declined') return { success: false, message: 'A declined order request cannot be converted.' }

  // Claims the conversion BEFORE doing any real work - an atomic
  // conditional update (only succeeds if converted_invoice_id is still
  // null and status isn't already 'converted') makes a double-click or a
  // race between two admin tabs produce only one invoice, not two: the
  // loser's update affects zero rows and bails out below instead of
  // rendering a second PDF.
  const previousStatus = current.status
  const { data: claimed } = await supabase
    .from('order_requests')
    .update({ status: 'converted' })
    .eq('id', orderRequestId)
    .is('converted_invoice_id', null)
    .neq('status', 'converted')
    .select('id, customer_id, tax_rate, customer_notes, submitter_name, submitter_email')
    .maybeSingle()
  if (!claimed) {
    const { data: raceCheck } = await supabase.from('order_requests').select('converted_invoice_id').eq('id', orderRequestId).maybeSingle()
    if (raceCheck?.converted_invoice_id) redirect('/invoices')
    return { success: false, message: 'This order request is already being converted.' }
  }

  try {
    const { data: items } = await supabase
      .from('order_request_items')
      .select('sku, name, specs, qty, unit_price, line_total')
      .eq('order_request_id', orderRequestId)
    const { data: customer } = claimed.customer_id
      ? await supabase
          .from('customers')
          .select('name, email, logo_url, brand_color, referral_source_id, referral_discount_used')
          .eq('id', claimed.customer_id)
          .maybeSingle()
      : { data: null }

    // Simple descriptions only (spec 7.1): item name (plus specs, when
    // present, to disambiguate the same name at a different size/length -
    // never a supplier name or part number, which these tables don't even
    // store), qty, and the snapshot unit price baked into line_total.
    const quoteItems = (items || []).filter((i) => isUpgradeSku(i.sku))
    if (quoteItems.length > 0 && quoteItems.length === (items || []).length) {
      throw new Error('This request is a chainsaw upgrade quote. Price the items before converting to an invoice.')
    }
    const lineItems = (items || []).map((i) => ({
      description: `${i.specs ? `${i.name} (${i.specs})` : i.name}${i.qty !== 1 ? ` x${i.qty}` : ''}${isUpgradeSku(i.sku) ? ' — quote on request' : ''}`,
      amount: isUpgradeSku(i.sku) ? 0 : Number(i.line_total) || 0,
    }))
    if (lineItems.length === 0) throw new Error('This order request has no line items to convert.')

    const taxableSubtotal = lineItems.reduce((sum, li) => sum + li.amount, 0)
    const applyReferralDiscount = !!customer?.referral_source_id && !customer?.referral_discount_used
    const referralDiscountAmount = applyReferralDiscount ? roundToCents(taxableSubtotal * 0.1) : 0
    const taxRatePercent = Number.isFinite(Number(claimed.tax_rate)) ? Number(claimed.tax_rate) : await getDefaultTaxRatePercent(supabase)

    const billing = computeInvoiceBilling({
      taxableSubtotal,
      otherCharges: -referralDiscountAmount,
      hasParts: true,
      taxRatePercent,
      includeCardSurcharge: true,
    })

    const otherLineItems = [
      ...(applyReferralDiscount ? [{ description: 'Referral Discount (10%)', amount: -referralDiscountAmount }] : []),
      ...(billing.taxLine ? [billing.taxLine] : []),
      ...(billing.surchargeLine ? [billing.surchargeLine] : []),
    ]
    const allLineItems = [...lineItems, ...otherLineItems]
    const invoiceTotal = allLineItems.reduce((sum, li) => sum + li.amount, 0)

    const { data: invoiceNumber, error: numberError } = await supabase.rpc('next_invoice_number')
    if (numberError || !invoiceNumber) throw new Error('Could not generate an invoice number.')

    const now = new Date()
    const pdfBuffer = await renderInvoicePdf({
      invoiceNumber,
      invoiceDate: now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
      customer: {
        name: customer?.name || claimed.submitter_name || 'Customer',
        email: customer?.email ?? claimed.submitter_email ?? null,
        phone: null,
        logoUrl: customer?.logo_url ?? null,
        brandColor: customer?.brand_color ?? null,
      },
      unit: null,
      partsLineItems: lineItems,
      laborLineItems: [],
      otherLineItems,
      logoUrl: 'https://app.savagechainsaws.com/images/logo.png',
      laborOnlyNote: false,
      showCardSurchargeDisclosure: !!billing.surchargeLine,
      notes: claimed.customer_notes ?? null,
    })

    const { data: invoiceRow, error: insertError } = await supabase
      .from('invoices')
      .insert({
        customer_id: claimed.customer_id,
        customer_name: customer?.name || claimed.submitter_name || 'Customer',
        customer_email: customer?.email ?? claimed.submitter_email ?? null,
        invoice_number: invoiceNumber,
        line_items: allLineItems,
        amount: invoiceTotal,
        description: `Invoice ${invoiceNumber}`,
        status: 'draft',
        sales_tax_rate: taxRatePercent,
        sales_tax_amount: billing.taxAmount,
        card_surcharge_amount: billing.surchargeAmount,
        notes: claimed.customer_notes ?? null,
      })
      .select('id')
      .single()
    if (insertError || !invoiceRow) throw new Error(insertError?.message || 'Could not save the invoice.')

    if (applyReferralDiscount && claimed.customer_id) {
      await supabase.from('customers').update({ referral_discount_used: true }).eq('id', claimed.customer_id)
    }

    const fileName = `${invoiceRow.id}.pdf`
    const { error: uploadError } = await supabase.storage.from('invoices').upload(fileName, pdfBuffer, { contentType: 'application/pdf', upsert: true })
    if (!uploadError) {
      const { data: { publicUrl } } = supabase.storage.from('invoices').getPublicUrl(fileName)
      await supabase.from('invoices').update({ pdf_url: publicUrl }).eq('id', invoiceRow.id)
    }

    await supabase.from('order_requests').update({ converted_invoice_id: invoiceRow.id }).eq('id', orderRequestId)
  } catch (err) {
    // Release the claim on failure - never leave the order stuck at
    // 'converted' with no invoice to show for it.
    await supabase.from('order_requests').update({ status: previousStatus }).eq('id', orderRequestId)
    return { success: false, message: err instanceof Error ? err.message : 'Could not convert this order request.' }
  }

  revalidatePath('/bot-requests')
  redirect('/invoices')
}
