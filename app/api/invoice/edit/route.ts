import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { getSessionInfo } from '@/lib/supabase/server'
import { resolveUnitParts, type ResolvedPart } from '@/lib/parts'
import { renderInvoicePdf } from '@/lib/invoicePdf'
import { computeInvoiceBilling, getDefaultTaxRatePercent, type LaborType } from '@/lib/billing'
import { toTitleCase, normalizeEmail } from '@/lib/text'
import { invoiceNotSavedResponse } from '@/lib/invoiceSaveFailure'

function matchPartSku(description: string, parts: ResolvedPart[]): string | undefined {
  const descWords = new Set((description.toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => w.length >= 4))
  if (descWords.size === 0) return undefined
  let best: { sku: string; score: number } | null = null
  for (const p of parts) {
    const nameWords = (p.part_name.toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => w.length >= 4)
    const score = nameWords.filter(w => descWords.has(w)).length
    if (score > 0 && (!best || score > best.score)) best = { sku: p.sku, score }
  }
  return best?.sku
}

// Admin-only. Re-saves an already-generated invoice's line items - the
// "mid-service change request" flow (customer calls, wants a chain added),
// available both from a unit's expanded panel and directly from the /invoices
// table (EditInvoiceButton) via the shared EditInvoiceForm. Deliberately
// mirrors app/api/invoice/route.ts's computation almost exactly (same
// billing rules, same PDF renderer) but UPDATEs the existing invoices row in
// place rather than inserting a new one, and reuses the existing
// invoice_number and storage filename so nothing about the invoice's
// identity changes - only its contents and total.
//
// Works for both invoice shapes: a unit-linked invoice (unit_id set) gets
// its real unit's identity + resolved parts back in the regenerated PDF and
// SKU matching, same as creation; a standalone/custom invoice (no unit_id -
// see app/api/invoice/custom/route.ts) has no unit to look up at all, so the
// PDF regenerates without a unit block, matching how it was first created.
// Which case applies is read from the invoice's own stored unit_id, never
// trusted from the client.
export async function POST(request: NextRequest) {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  }

  const formData = await request.formData()
  const invoiceId = (formData.get('invoice_id') as string) || ''
  const partsDescriptions = formData.getAll('parts_description') as string[]
  const partsPrices = formData.getAll('parts_price') as string[]
  const partsQuantities = formData.getAll('parts_quantity') as string[]
  const laborDescriptions = formData.getAll('labor_description') as string[]
  const laborPrices = formData.getAll('labor_price') as string[]
  const priorityFeeRaw = formData.get('priority_fee') as string
  const referralDiscountAmount = Number(formData.get('referral_discount_amount')) || 0
  const laborTypeRaw = formData.get('labor_type') as string
  const taxRatePercentRaw = formData.get('tax_rate_percent') as string
  const includeCardSurcharge = formData.get('include_card_surcharge') === 'true'
  const notes = ((formData.get('notes') as string) || '').trim() || null
  if (!invoiceId) {
    return NextResponse.json({ error: 'Missing invoice_id' }, { status: 400 })
  }

  const { data: existingInvoice } = await supabase
    .from('invoices')
    .select('id, unit_id, customer_id, customer_name, customer_email, invoice_number, paid_at, square_payment_link_url, stripe_payment_link_url, unit_model, unit_serial, invoice_payments(amount, method, paid_on, note)')
    .eq('id', invoiceId)
    .single()
  if (!existingInvoice) {
    return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })
  }
  const unitId = existingInvoice.unit_id as string | null

  // parts_price is always a per-unit amount - quantity multiplies it into
  // the line's actual billed amount, see app/api/invoice/route.ts.
  const rawPartsLineItems = partsDescriptions
    .map((description, i) => {
      const quantity = Math.max(1, parseInt(partsQuantities[i] || '1', 10) || 1)
      const unitPrice = Number(partsPrices[i]) || 0
      return { description: description.trim(), amount: unitPrice * quantity, quantity }
    })
    .filter(li => li.description.length > 0)
  // See app/api/invoice/route.ts - Labor descriptions go through
  // liveTitleCase client-side, so they need the same save-time toTitleCase
  // pass every other title-cased field gets.
  const rawLaborLineItems = laborDescriptions
    .map((description, i) => ({ description: toTitleCase(description), amount: Number(laborPrices[i]) || 0 }))
    .filter(li => li.description.length > 0)
  const priorityFee = priorityFeeRaw ? Number(priorityFeeRaw) : 0

  if (rawPartsLineItems.length === 0 && rawLaborLineItems.length === 0 && !priorityFee) {
    return NextResponse.json({ error: 'Add at least one line item with a description.' }, { status: 400 })
  }

  const hasParts = rawPartsLineItems.length > 0
  const laborType: LaborType = laborTypeRaw === 'STLA' || laborTypeRaw === 'NTSTLA' ? laborTypeRaw : hasParts ? 'STLA' : 'NTSTLA'
  const laborLineItems = rawLaborLineItems.map(li => ({ ...li, description: `${li.description} (${laborType})` }))
  const taxRatePercent = taxRatePercentRaw && Number.isFinite(Number(taxRatePercentRaw))
    ? Number(taxRatePercentRaw)
    : await getDefaultTaxRatePercent(supabase)

  const { data: unit } = unitId
    ? await supabase
        .from('units')
        .select('id, model, serial_number, equipment_type, customer_id, nickname, thumbnail_url, photo_url')
        .eq('id', unitId)
        .single()
    : { data: null }
  if (unitId && !unit) {
    return NextResponse.json({ error: 'Unit not found' }, { status: 404 })
  }

  // Unit-linked invoice: customer identity is always derived live from the
  // real linked unit/customer records (never editable here - see Edit
  // Customer for that). Standalone invoice (no unit_id): customer_name/
  // customer_email are this invoice's own stored fields, exactly like
  // creation (see app/api/invoice/custom/route.ts) - fully editable here,
  // "as if recreating" it, including re-linking customer_id.
  let pdfCustomerName: string
  let pdfCustomerEmail: string | null
  let pdfCustomerPhone: string | null
  let pdfLogoUrl: string | null
  let pdfBrandColor: string | null
  let customerIdToSave = existingInvoice.customer_id
  let customerNameToSave = existingInvoice.customer_name
  let customerEmailToSave = existingInvoice.customer_email
  let unitModelToSave = existingInvoice.unit_model
  let unitSerialToSave = existingInvoice.unit_serial

  if (unitId) {
    const customerIdForLookup = unit?.customer_id || existingInvoice.customer_id
    const { data: customer } = customerIdForLookup
      ? await supabase
          .from('customers')
          .select('name, email, phone, logo_url, brand_color')
          .eq('id', customerIdForLookup)
          .single()
      : { data: null }
    pdfCustomerName = customer?.name || existingInvoice.customer_name || 'Customer'
    pdfCustomerEmail = customer?.email ?? existingInvoice.customer_email ?? null
    pdfCustomerPhone = customer?.phone ?? null
    pdfLogoUrl = customer?.logo_url ?? null
    pdfBrandColor = customer?.brand_color ?? null
  } else {
    const submittedCustomerId = ((formData.get('customer_id') as string) || '').trim() || null
    const submittedName = ((formData.get('customer_name') as string) || '').trim()
    const submittedEmailRaw = ((formData.get('customer_email') as string) || '').trim()
    const { data: linkedCustomer } = submittedCustomerId
      ? await supabase.from('customers').select('logo_url, brand_color').eq('id', submittedCustomerId).maybeSingle()
      : { data: null }
    pdfCustomerName = submittedName ? toTitleCase(submittedName) : existingInvoice.customer_name || 'Customer'
    pdfCustomerEmail = submittedEmailRaw ? normalizeEmail(submittedEmailRaw) : null
    pdfCustomerPhone = null
    pdfLogoUrl = linkedCustomer?.logo_url ?? null
    pdfBrandColor = linkedCustomer?.brand_color ?? null
    customerIdToSave = submittedCustomerId
    customerNameToSave = pdfCustomerName
    customerEmailToSave = pdfCustomerEmail
    unitModelToSave = ((formData.get('unit_model') as string) || '').trim() || null
    unitSerialToSave = ((formData.get('unit_serial') as string) || '').trim() || null
  }

  let resolvedParts: ResolvedPart[] = []
  if (unit) {
    const [{ data: modelPartsAll }, { data: unitOverrides }] = await Promise.all([
      supabase.from('model_parts').select('*'),
      supabase.from('unit_part_overrides').select('*').eq('unit_id', unit.id),
    ])
    resolvedParts = resolveUnitParts(unit, modelPartsAll || [], unitOverrides || [])
  }
  const partsLineItems = rawPartsLineItems.map(li => ({
    description: li.quantity > 1 ? `${li.description} x${li.quantity}` : li.description,
    amount: li.amount,
    sku: matchPartSku(li.description, resolvedParts),
  }))

  const now = new Date()
  const logoUrl = new URL('/images/logo.png', request.url).toString()

  // The referral discount, if this invoice originally had one, carries
  // forward unchanged - it's a one-time flag already flipped on the
  // customer's record when the invoice was first created, so editing later
  // never re-evaluates eligibility or re-applies it.
  const partsAndLaborSubtotal = [...partsLineItems, ...laborLineItems].reduce((sum, li) => sum + li.amount, 0)

  const billing = computeInvoiceBilling({
    taxableSubtotal: partsAndLaborSubtotal,
    otherCharges: priorityFee - referralDiscountAmount,
    hasParts,
    taxRatePercent,
    includeCardSurcharge,
  })

  // Order requested by a customer reading the PDF: tax, then discount,
  // then the combined Grand Total below both - priority fee/surcharge
  // aren't part of that ask, so they keep their existing relative spots
  // (priority fee before tax, surcharge last).
  const otherLineItems = [
    ...(priorityFeeRaw ? [{ description: 'Priority Fee', amount: priorityFee }] : []),
    ...(billing.taxLine ? [billing.taxLine] : []),
    ...(referralDiscountAmount > 0 ? [{ description: 'Referral Discount (10%)', amount: -referralDiscountAmount }] : []),
    ...(billing.surchargeLine ? [billing.surchargeLine] : []),
  ]
  const lineItems = [...partsLineItems, ...laborLineItems, ...otherLineItems]
  const invoiceTotal = lineItems.reduce((sum, li) => sum + li.amount, 0)

  // Keeps a PDF regenerated from the admin UI consistent with one
  // regenerated by the bot invoice-management API (see docs/bot-api.md) -
  // whichever one last edited this invoice, the Payments/Balance Due
  // section reflects whatever's actually in invoice_payments, not just
  // whichever code path happened to touch it most recently.
  const payments = (existingInvoice.invoice_payments || []).map(p => ({
    amount: Number(p.amount) || 0,
    method: p.method as string,
    paidOn: p.paid_on as string,
    note: p.note as string | null,
  }))
  const balanceDue = payments.length > 0 ? Math.round((invoiceTotal - payments.reduce((sum, p) => sum + p.amount, 0)) * 100) / 100 : null

  const pdfBuffer = await renderInvoicePdf({
    invoiceNumber: existingInvoice.invoice_number,
    invoiceDate: now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    customer: {
      name: pdfCustomerName,
      email: pdfCustomerEmail,
      phone: pdfCustomerPhone,
      logoUrl: pdfLogoUrl,
      brandColor: pdfBrandColor,
    },
    unit: unit
      ? {
          model: unit.model,
          serialNumber: unit.serial_number,
          equipmentType: unit.equipment_type,
          nickname: unit.nickname,
          thumbnailUrl: unit.thumbnail_url || unit.photo_url || null,
        }
      : unitModelToSave || unitSerialToSave
      ? { model: unitModelToSave, serialNumber: unitSerialToSave, equipmentType: null }
      : null,
    partsLineItems,
    laborLineItems,
    otherLineItems,
    logoUrl,
    laborOnlyNote: billing.laborOnlyNote,
    showCardSurchargeDisclosure: !!billing.surchargeLine,
    notes,
    payments: payments.length > 0 ? payments : undefined,
    balanceDue,
  })

  // Editing the total invalidates any payment link already generated for
  // the old amount - clear it so the invoices list falls back to showing
  // "Generate Payment Link" instead of a Pay Now button that would charge
  // the wrong total. Never touched once the invoice is actually paid.
  const clearStalePaymentLink =
    !existingInvoice.paid_at && !!(existingInvoice.square_payment_link_url || existingInvoice.stripe_payment_link_url)

  // savedOk only ever becomes true once both the edited line items/total
  // AND the regenerated PDF are actually saved - anything short of that
  // used to still return this same rendered PDF with a plain 200,
  // indistinguishable from a real save (see invoiceNotSavedResponse for
  // the real incident that came from exactly this gap on the create
  // routes - the same silent-failure shape applies here on edit).
  let savedOk = false
  let saveFailureReason = 'An unexpected error occurred while saving your changes.'
  try {
    const { error: updateError } = await supabase
      .from('invoices')
      .update({
        line_items: lineItems,
        amount: invoiceTotal,
        sales_tax_rate: taxRatePercent,
        sales_tax_amount: billing.taxAmount,
        card_surcharge_amount: billing.surchargeAmount,
        labor_type: laborType,
        notes,
        // Only ever touched for a standalone invoice - a unit-linked one's
        // customer identity is never stored on the invoice row itself.
        ...(!unitId
          ? {
              customer_id: customerIdToSave,
              customer_name: customerNameToSave,
              customer_email: customerEmailToSave,
              unit_model: unitModelToSave,
              unit_serial: unitSerialToSave,
            }
          : {}),
        ...(clearStalePaymentLink
          ? {
              square_payment_link_id: null,
              square_order_id: null,
              square_payment_link_url: null,
              stripe_checkout_session_id: null,
              stripe_payment_link_url: null,
            }
          : {}),
      })
      .eq('id', invoiceId)

    if (updateError) {
      saveFailureReason = `The updated line items/total could not be saved (${updateError.message}) - the invoice still shows its PREVIOUS amount/line items. Try again.`
    } else {
      const fileName = `${invoiceId}.pdf`
      const { error: uploadError } = await supabase.storage
        .from('invoices')
        .upload(fileName, pdfBuffer, {
          contentType: 'application/pdf',
          upsert: true,
        })
      if (uploadError) {
        saveFailureReason = `The updated line items/total were saved, but the new PDF failed to upload (${uploadError.message}). Whatever PDF was on file before (if any) is still what the Invoices list/customer portal will show until you try Edit again.`
      } else {
        const { data: { publicUrl } } = supabase.storage.from('invoices').getPublicUrl(fileName)
        if (unitId) {
          await supabase.from('units').update({ invoice_url: publicUrl }).eq('id', unitId)
        }
        await supabase.from('invoices').update({ pdf_url: publicUrl }).eq('id', invoiceId)
        savedOk = true
      }
    }
  } catch (err) {
    console.error('Failed to save edited invoice:', err)
    saveFailureReason = err instanceof Error ? err.message : saveFailureReason
  }

  revalidatePath('/')
  revalidatePath('/invoices')

  if (!savedOk) {
    return invoiceNotSavedResponse({ pdfBuffer, invoiceNumber: existingInvoice.invoice_number, reason: saveFailureReason })
  }

  return new NextResponse(new Uint8Array(pdfBuffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="invoice-${existingInvoice.invoice_number}.pdf"`,
    },
  })
}
