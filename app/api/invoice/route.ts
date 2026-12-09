import { NextRequest, NextResponse } from 'next/server'
import { getSessionInfo } from '@/lib/supabase/server'
import { resolveUnitParts, type ResolvedPart } from '@/lib/parts'
import { renderInvoicePdf } from '@/lib/invoicePdf'
import { computeInvoiceBilling, getDefaultTaxRatePercent, type LaborType } from '@/lib/billing'
import { toTitleCase } from '@/lib/text'
import { invoiceNotSavedResponse } from '@/lib/invoiceSaveFailure'
import { captureOrderHistory, historyLinesFromPartsAndLabor, supabaseOrderHistoryStore } from '@/lib/orderHistory'

// Admin types a free-text Parts line item (e.g. "Replacement chain") with
// no dropdown tying it to a specific catalog part, so there's no exact key
// to join on - only the resolved model-parts/overrides list for this unit.
// Score each candidate by how many significant (4+ letter/digit) words it
// shares with the typed description and take the best match, so "Stock
// mower blade" correctly prefers "STOCK MOWER BLADE" over the less
// specific "HIGH LIFT BLADE" rather than matching on "blade" alone.
// Returns undefined (no SKU shown) rather than guess when nothing shares
// a word - a missing SKU is far less misleading than a wrong one on a
// document customers use for their own bookkeeping.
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

// Admin-only. Generates a PDF invoice on demand from a unit's current
// data plus admin-entered fee amounts, and saves it as the unit's current
// invoice/quote (units.invoice_url) - reused as-is whether this runs at
// the diagnosis step (an estimate the customer reviews before approving
// work) or later for a final invoice. The same unit can be re-invoiced any
// time with different numbers; each run replaces the previous document.
export async function POST(request: NextRequest) {
  const { supabase, isAdmin } = await getSessionInfo()
  if (!isAdmin) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  }

  const formData = await request.formData()
  const unitId = (formData.get('unit_id') as string) || ''
  const partsDescriptions = formData.getAll('parts_description') as string[]
  const partsPrices = formData.getAll('parts_price') as string[]
  const partsQuantities = formData.getAll('parts_quantity') as string[]
  const laborDescriptions = formData.getAll('labor_description') as string[]
  const laborPrices = formData.getAll('labor_price') as string[]
  const priorityFeeRaw = formData.get('priority_fee') as string
  const laborTypeRaw = formData.get('labor_type') as string
  const taxRatePercentRaw = formData.get('tax_rate_percent') as string
  const includeCardSurcharge = formData.get('include_card_surcharge') === 'true'
  const notes = ((formData.get('notes') as string) || '').trim() || null
  const offerPaymentPlan = formData.get('offer_payment_plan') === 'true'
  if (!unitId) {
    return NextResponse.json({ error: 'Missing unit_id' }, { status: 400 })
  }

  // parts_price is always a per-unit amount (e.g. the parts_catalog retail
  // price for a SKU) - quantity multiplies it into the line's actual billed
  // amount, and gets appended to the printed description (e.g. "Sleeve x3")
  // so the PDF shows what was actually billed rather than a bare unit price.
  const rawPartsLineItems = partsDescriptions
    .map((description, i) => {
      const quantity = Math.max(1, parseInt(partsQuantities[i] || '1', 10) || 1)
      const unitPrice = Number(partsPrices[i]) || 0
      return { description: description.trim(), amount: unitPrice * quantity, quantity, unitPrice }
    })
    .filter(li => li.description.length > 0)
  // Labor (unlike Parts, which doubles as a SKU-search box and
  // intentionally skips live title-casing - see InvoiceItemGroup/
  // skuLookup) goes through liveTitleCase client-side, so it needs the
  // same save-time toTitleCase pass every other title-cased field gets -
  // otherwise a caps-lock-typed description could still land on the PDF
  // with a stray capital (see lib/text.ts).
  const rawLaborLineItems = laborDescriptions
    .map((description, i) => ({ description: toTitleCase(description), amount: Number(laborPrices[i]) || 0 }))
    .filter(li => li.description.length > 0)
  const priorityFee = priorityFeeRaw ? Number(priorityFeeRaw) : 0

  if (rawPartsLineItems.length === 0 && rawLaborLineItems.length === 0 && !priorityFee) {
    return NextResponse.json({ error: 'Add at least one line item with a description.' }, { status: 400 })
  }

  // Any Parts line item at all makes the whole invoice taxable (Fla. Admin.
  // Code 12A-1.006) and selects the labor line's STLA type - Jesse's
  // labor_type override (if any) still wins over this auto-detection.
  const hasParts = rawPartsLineItems.length > 0
  const laborType: LaborType = laborTypeRaw === 'STLA' || laborTypeRaw === 'NTSTLA' ? laborTypeRaw : hasParts ? 'STLA' : 'NTSTLA'
  // Shown plainly on the invoice line itself, not just tracked internally.
  const laborLineItems = rawLaborLineItems.map(li => ({ ...li, description: `${li.description} (${laborType})` }))
  const taxRatePercent = taxRatePercentRaw && Number.isFinite(Number(taxRatePercentRaw))
    ? Number(taxRatePercentRaw)
    : await getDefaultTaxRatePercent(supabase)

  const { data: unit } = await supabase
    .from('units')
    .select('id, model, serial_number, equipment_type, customer_id, nickname, thumbnail_url, photo_url')
    .eq('id', unitId)
    .single()
  if (!unit) {
    return NextResponse.json({ error: 'Unit not found' }, { status: 404 })
  }

  const { data: customer } = unit.customer_id
    ? await supabase
        .from('customers')
        .select('name, email, phone, logo_url, brand_color, referral_source_id, referral_discount_used, payment_plans_enabled')
        .eq('id', unit.customer_id)
        .single()
    : { data: null }

  const [{ data: modelPartsAll }, { data: unitOverrides }] = await Promise.all([
    supabase.from('model_parts').select('*'),
    supabase.from('unit_part_overrides').select('*').eq('unit_id', unitId),
  ])
  const resolvedParts = resolveUnitParts(unit, modelPartsAll || [], unitOverrides || [])
  // Attach each Parts line item's best-matching SKU (if any) so it prints
  // directly under that line in the PDF, instead of every resolved part
  // for the unit's model being dumped in one disconnected list at the
  // bottom regardless of what was actually invoiced.
  const partsLineItems = rawPartsLineItems.map(li => ({
    description: li.quantity > 1 ? `${li.description} x${li.quantity}` : li.description,
    amount: li.amount,
    sku: matchPartSku(li.description, resolvedParts),
  }))

  const now = new Date()
  // Shared, atomic sequence (SC-0001, SC-0002, ...) - see migration
  // add_sequential_invoice_numbering. Replaces the old
  // SC-<date>-<unit id prefix> format, which wasn't a clean sequence and
  // wasn't unique across re-invoices of different units on the same day.
  const { data: invoiceNumber, error: numberError } = await supabase.rpc('next_invoice_number')
  if (numberError || !invoiceNumber) {
    return NextResponse.json({ error: 'Could not generate an invoice number. Please try again.' }, { status: 500 })
  }
  const logoUrl = new URL('/images/logo.png', request.url).toString()

  // First-service referral discount - 10% off the itemized parts+labor
  // subtotal only (never the priority fee), applied automatically exactly
  // once per referred customer. referral_discount_used is flipped after the
  // invoice row below is successfully saved, so a failed save never burns
  // the discount without the customer actually getting it on a document.
  const applyReferralDiscount = !!customer?.referral_source_id && !customer?.referral_discount_used
  const partsAndLaborSubtotal = [...partsLineItems, ...laborLineItems].reduce((sum, li) => sum + li.amount, 0)
  const referralDiscountAmount = applyReferralDiscount ? Math.round(partsAndLaborSubtotal * 0.10 * 100) / 100 : 0

  const billing = computeInvoiceBilling({
    taxableSubtotal: partsAndLaborSubtotal,
    otherCharges: priorityFee - referralDiscountAmount,
    hasParts,
    taxRatePercent,
    includeCardSurcharge,
  })

  const otherLineItems = [
    ...(applyReferralDiscount ? [{ description: 'Referral Discount (10%)', amount: -referralDiscountAmount }] : []),
    ...(priorityFeeRaw ? [{ description: 'Priority Fee', amount: priorityFee }] : []),
    ...(billing.taxLine ? [billing.taxLine] : []),
    ...(billing.surchargeLine ? [billing.surchargeLine] : []),
  ]
  const lineItems = [...partsLineItems, ...laborLineItems, ...otherLineItems]
  const invoiceTotal = lineItems.reduce((sum, li) => sum + li.amount, 0)

  const pdfBuffer = await renderInvoicePdf({
    invoiceNumber,
    invoiceDate: now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    customer: {
      name: customer?.name || 'Customer',
      email: customer?.email ?? null,
      phone: customer?.phone ?? null,
      logoUrl: customer?.logo_url ?? null,
      brandColor: customer?.brand_color ?? null,
    },
    unit: {
      model: unit.model,
      serialNumber: unit.serial_number,
      equipmentType: unit.equipment_type,
      nickname: unit.nickname,
      thumbnailUrl: unit.thumbnail_url || unit.photo_url || null,
    },
    partsLineItems,
    laborLineItems,
    otherLineItems,
    logoUrl,
    laborOnlyNote: billing.laborOnlyNote,
    showCardSurchargeDisclosure: !!billing.surchargeLine,
    notes,
  })

  // Saves this as the unit's current invoice/quote so it shows up for the
  // customer (e.g. alongside diagnosis notes, before they decide), and as
  // a full itemized record in the invoices table for the admin's own
  // bookkeeping (see /invoices).
  //
  // The invoices row is inserted BEFORE the storage upload so the upload
  // path can key off the row's own id, which is always unique - the
  // previous `${unitId}-${invoiceNumber}` filename collided (same day +
  // same unit = same name) whenever a unit was re-invoiced more than once
  // in one day, silently failing the re-upload since it used upsert:false.
  //
  // savedOk only ever becomes true once the invoice row exists AND its PDF
  // is uploaded AND pdf_url is set - anything short of that used to still
  // return this same rendered PDF with a plain 200, indistinguishable from
  // a real save (see invoiceNotSavedResponse for the real incident that
  // came from exactly this gap, on the standalone/custom invoice route).
  let savedOk = false
  let saveFailureReason = 'An unexpected error occurred while saving.'
  try {
    const { data: invoiceRow, error: insertError } = await supabase
      .from('invoices')
      .insert({
        unit_id: unitId,
        customer_id: unit.customer_id,
        customer_name: customer?.name || null,
        customer_email: customer?.email || null,
        invoice_number: invoiceNumber,
        line_items: lineItems,
        amount: invoiceTotal,
        description: `Invoice ${invoiceNumber}`,
        status: 'sent',
        sales_tax_rate: taxRatePercent,
        sales_tax_amount: billing.taxAmount,
        card_surcharge_amount: billing.surchargeAmount,
        labor_type: laborType,
        notes,
        // Re-checked server-side against the customer's own eligibility
        // rather than trusting the checkbox alone - it only renders when
        // customerPaymentPlansEnabled was true at page-load time, but that
        // flag could have been turned off since.
        payment_plan_offered: offerPaymentPlan && !!customer?.payment_plans_enabled,
      })
      .select('id')
      .single()

    if (insertError || !invoiceRow?.id) {
      saveFailureReason = `The invoice record itself could not be created${insertError ? ` (${insertError.message})` : ''} - nothing was saved, so this invoice number went unused. Try again.`
    } else {
      if (applyReferralDiscount && unit.customer_id) {
        await supabase.from('customers').update({ referral_discount_used: true }).eq('id', unit.customer_id)
      }

      const fileName = `${invoiceRow.id}.pdf`
      const { error: uploadError } = await supabase.storage
        .from('invoices')
        .upload(fileName, pdfBuffer, {
          contentType: 'application/pdf',
          upsert: true,
        })
      if (uploadError) {
        saveFailureReason = `The invoice record was saved (it's in the Invoices list as ${invoiceNumber}), but its PDF failed to upload (${uploadError.message}). Open it from the Invoices list and use Edit to regenerate the PDF - don't create this invoice again from scratch.`
      } else {
        const { data: { publicUrl } } = supabase.storage.from('invoices').getPublicUrl(fileName)
        await supabase.from('units').update({ invoice_url: publicUrl }).eq('id', unitId)
        await supabase.from('invoices').update({ pdf_url: publicUrl }).eq('id', invoiceRow.id)
        savedOk = true
        try {
          const captured = await captureOrderHistory(supabaseOrderHistoryStore(supabase), {
            customerId: unit.customer_id,
            customerName: customer?.name || 'Customer',
            orderedAt: now.toISOString(),
            reference: invoiceNumber,
            invoiceId: invoiceRow.id,
            lines: historyLinesFromPartsAndLabor({
              parts: rawPartsLineItems.map((li, index) => ({
                description: li.description,
                quantity: li.quantity,
                unitPrice: li.unitPrice,
                partNumber: partsLineItems[index]?.sku ?? null,
              })),
              labor: rawLaborLineItems.map(li => ({ description: li.description, amount: li.amount })),
            }),
          })
          if (captured.error) console.error('Order history capture failed (invoice was saved):', captured.error)
        } catch (err) {
          console.error('Order history capture failed (invoice was saved):', err)
        }
      }
    }
  } catch (err) {
    console.error('Failed to save generated invoice to unit:', err)
    saveFailureReason = err instanceof Error ? err.message : saveFailureReason
  }

  if (!savedOk) {
    return invoiceNotSavedResponse({ pdfBuffer, invoiceNumber, reason: saveFailureReason })
  }

  return new NextResponse(new Uint8Array(pdfBuffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="invoice-${invoiceNumber}.pdf"`,
    },
  })
}
