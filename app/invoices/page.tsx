import { Fragment } from 'react'
import { getSessionInfo } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { getDefaultTaxRatePercent, getInvoiceBalance } from '@/lib/billing'
import { unitLabel } from '@/lib/units'
import CreateInvoiceButton from '../components/CreateInvoiceButton'
import InvoiceActionButtons from '../components/InvoiceActionButtons'
import PaymentPlanSection from '../components/PaymentPlanSection'
import PaymentsSection from '../components/PaymentsSection'
import DueDateForm from '../components/DueDateForm'
import { setInvoiceDueDate } from '../actions/invoiceDueDate'
import {
  startPaymentPlan,
  offerPaymentPlan,
  generateInstallmentPaymentLink,
  checkInstallmentPaymentStatus,
  toggleInstallmentManualPaid,
} from '../actions/paymentPlans'

// Admin-only running record of every invoice ever generated (per-unit and
// standalone), for the admin's own tax/bookkeeping use - a plain list
// pulled straight from the invoices table rather than having to open each
// unit individually. See app/api/invoice/route.ts and
// app/api/invoice/custom/route.ts for where these rows get written.
export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>
}) {
  const { supabase, user, isAdmin } = await getSessionInfo()
  if (!user || !isAdmin) redirect('/login')

  const params = await searchParams
  const view = params.view === 'archived' ? 'archived' : 'active'

  // For the "+ New Invoice" modal's customer-picker (see
  // CreateCustomInvoiceForm) - same shape/fields as the dashboard's own
  // fetch for the same form (app/page.tsx).
  const { data: customers } = await supabase.from('customers').select('id, name, email, phone').order('name')
  const mappedCustomers = (customers || []).map(c => ({ id: c.id, name: c.name, email: c.email, phone: c.phone }))
  const defaultTaxRatePercent = await getDefaultTaxRatePercent(supabase)

  const { data: invoices } = await supabase
    .from('invoices')
    .select(
      'id, customer_id, customer_name, customer_email, invoice_number, amount, description, status, due_date, pdf_url, created_at, sent_at, sent_to, square_payment_link_url, stripe_payment_link_url, paid_at, paid_via, archived_at, unit_id, unit_model, unit_serial, line_items, sales_tax_rate, card_surcharge_amount, labor_type, payment_plan_offered, notes, zelle_claim_reference, units(invoice_url, status, model, equipment_type, serial_number, nickname, customers(name, email)), customers(name, email, payment_plans_enabled), invoice_payment_plans(id, installment_count, frequency, status, invoice_installments(id, sequence, amount, due_date, paid_at, paid_via, square_payment_link_url, stripe_payment_link_url)), invoice_payments(amount, method, paid_on, note)'
    )
    .order('created_at', { ascending: false })

  const rows = (invoices || []).map(inv => {
    const unit = inv.units as unknown as {
      invoice_url?: string | null
      status?: string | null
      model?: string | null
      equipment_type?: string | null
      serial_number?: string | null
      nickname?: string | null
      customers?: { name?: string; email?: string } | null
    } | null
    const unitCustomer = unit?.customers
    const directCustomer = inv.customers as unknown as { name?: string; email?: string; payment_plans_enabled?: boolean } | null
    const displayName = inv.customer_name || directCustomer?.name || unitCustomer?.name || 'Unknown Customer'
    const plan = (inv.invoice_payment_plans as unknown as {
      id: string
      installment_count: number
      frequency: string
      status: string
      invoice_installments: {
        id: string
        sequence: number
        amount: number
        due_date: string | null
        paid_at: string | null
        paid_via: string | null
        square_payment_link_url: string | null
        stripe_payment_link_url: string | null
      }[]
    }[] | null)?.[0] || null
    // Prefers what was actually on the PDF at send time (customer_email,
    // captured at generation - see app/api/invoice/*.ts) over the linked
    // customer record's current email, so the prefill matches what the
    // customer was billed as, falling back to the record for older
    // invoices generated before customer_email existed.
    const defaultEmail = inv.customer_email || directCustomer?.email || unitCustomer?.email || ''
    const payments = ((inv.invoice_payments as unknown as { amount: number; method: string; paid_on: string; note: string | null }[]) || []).map(p => ({
      amount: Number(p.amount) || 0,
      method: p.method,
      paidOn: p.paid_on,
      note: p.note,
    }))
    const pdfUrl = inv.pdf_url || unit?.invoice_url || null
    const paidAt = inv.paid_at as string | null
    const archivedAt = inv.archived_at as string | null
    return {
      id: inv.id as string,
      date: inv.created_at as string,
      invoiceNumber: (inv.invoice_number as string) || (inv.description as string) || '—',
      customerName: displayName,
      customerId: inv.customer_id as string | null,
      defaultEmail,
      amount: Number(inv.amount) || 0,
      status: (inv.status as string) || 'sent',
      dueDate: inv.due_date as string | null,
      pdfUrl,
      sentAt: inv.sent_at as string | null,
      sentTo: inv.sent_to as string | null,
      paymentLinkUrl: (inv.square_payment_link_url || inv.stripe_payment_link_url) as string | null,
      paidAt,
      paidVia: inv.paid_via as string | null,
      archivedAt,
      zelleClaimReference: inv.zelle_claim_reference as string | null,
      unitId: inv.unit_id as string | null,
      unitModel: inv.unit_model as string | null,
      unitSerial: inv.unit_serial as string | null,
      // Always kept, even once the unit's been picked up - Jesse still
      // needs to see which saw an unpaid balance belongs to. Only whether
      // it's clickable depends on status: a unit flips to 'Fleet' once
      // picked up, and the dashboard's "All Units - Repair Flow" accordion
      // (what the deep-link below opens) excludes Fleet units entirely, so
      // linking to one there would land on a page whose target panel never
      // renders - unitLinkable false just drops the link, never the label.
      unitLabel: unit ? unitLabel(unit) : null,
      unitLinkable: !!(unit && unit.status !== 'Fleet'),
      lineItems: inv.line_items as { description: string; amount: number }[] | null,
      taxRatePercent: Number(inv.sales_tax_rate) || 0,
      cardSurchargeAmount: Number(inv.card_surcharge_amount) || 0,
      laborType: (inv.labor_type as 'STLA' | 'NTSTLA' | null) || null,
      notes: inv.notes as string | null,
      payments,
      // Paid invoices archive automatically the moment paid_at is set - no
      // separate "move to archive" step needed, the view filter below is
      // the whole mechanism. archived_at lets the admin also archive an
      // invoice that isn't paid (e.g. cancelled/written off).
      isArchived: !!paidAt || !!archivedAt,
      paymentPlansEnabledForCustomer: !!directCustomer?.payment_plans_enabled,
      paymentPlanOffered: !!inv.payment_plan_offered,
      paymentPlan: plan
        ? {
            id: plan.id,
            installmentCount: plan.installment_count,
            frequency: plan.frequency,
            status: plan.status,
            installments: [...plan.invoice_installments]
              .sort((a, b) => a.sequence - b.sequence)
              .map(i => ({
                id: i.id,
                sequence: i.sequence,
                amount: Number(i.amount) || 0,
                dueDate: i.due_date,
                paidAt: i.paid_at,
                paidVia: i.paid_via,
                paymentLinkUrl: i.square_payment_link_url || i.stripe_payment_link_url,
              })),
          }
        : null,
    }
  })

  const activeRows = rows.filter(r => !r.isArchived)
  const archivedRows = rows.filter(r => r.isArchived)
  // Active invoices on a payment-plan track sit there for a while by design
  // (weekly/biweekly/monthly installments, or still waiting on the customer
  // to even pick a schedule) rather than a one-time unpaid balance - bumped
  // to the bottom of their own bracket instead of mixed in with invoices
  // actually awaiting a single payment, so the main list only shows what
  // needs attention right now. Covers both an already-running plan AND one
  // merely offered (payment_plan_offered) but not yet chosen - the moment
  // Jesse diverts an invoice off the full-price track, it belongs here.
  const isPaymentPlanRow = (r: typeof activeRows[number]) =>
    (r.paymentPlan && r.paymentPlan.status === 'Active') || r.paymentPlanOffered
  const nonPlanActiveRows = activeRows.filter(r => !isPaymentPlanRow(r))
  const planActiveRows = activeRows.filter(isPaymentPlanRow)
  const visibleRows = view === 'archived' ? archivedRows : [...nonPlanActiveRows, ...planActiveRows]
  const paymentPlanDividerIndex = view === 'archived' || planActiveRows.length === 0 ? -1 : nonPlanActiveRows.length

  const now = new Date()
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const totalThisMonth = rows
    .filter(r => new Date(r.date) >= monthStart)
    .reduce((sum, r) => sum + r.amount, 0)
  const totalAllTime = rows.reduce((sum, r) => sum + r.amount, 0)
  // Pending = the remaining BALANCE on each active invoice (amount minus
  // anything already recorded in invoice_payments - e.g. a partial Zelle/
  // Cash/Apple Cash payment logged via the bot invoice API), not the full
  // invoiced amount - an invoice with $200 already paid toward a $500
  // total is only really $300 still pending.
  const pendingTotal = activeRows.reduce((sum, r) => sum + getInvoiceBalance(r.amount, r.payments, r.paidAt), 0)
  // "Collected" means actually paid, not just archived - a manually
  // archived-but-unpaid invoice sits in the Archived tab too, but its
  // amount was never actually taken in, so it's excluded from this sum.
  // Includes partial payments already received on invoices that AREN'T
  // fully paid yet (real cash in hand either way) - once an invoice DOES
  // reach paid_at, its whole amount counts instead of re-summing its
  // individual payments, so the same dollars are never counted twice.
  const collectedTotal =
    rows.filter(r => r.paidAt).reduce((sum, r) => sum + r.amount, 0) +
    rows.filter(r => !r.paidAt).reduce((sum, r) => sum + r.payments.reduce((pSum, p) => pSum + p.amount, 0), 0)

  return (
    <main className="min-h-screen bg-zinc-950 text-white p-4 sm:p-6 md:p-10">
      {/* Wider than the rest of the app's max-w-5xl pages on purpose - this
          table has a lot of columns plus a dense row of payment/admin
          actions, and capping it at 1024px forced horizontal scroll even
          on a full-width desktop monitor. max-w-7xl gives it room to lay
          out flat on standard screens (1440px+) instead. */}
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img src="/images/logo.png" alt="" className="h-10 w-10 object-contain" />
            <div>
              <h1 className="text-2xl font-bold">
                SAVAGE <span className="text-orange-500">CHAINSAWS</span>
              </h1>
              <p className="text-sm text-gray-400">All Invoices</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <CreateInvoiceButton
              customers={mappedCustomers}
              defaultTaxRatePercent={defaultTaxRatePercent}
            />
            <Link
              href="/"
              className="border border-zinc-700 hover:border-orange-500 text-sm px-4 py-2 rounded-lg transition whitespace-nowrap"
            >
              ← Back to Dashboard
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
            <p className="text-xs text-gray-500 uppercase">Invoiced This Month</p>
            <p className="text-3xl font-bold text-orange-400">${totalThisMonth.toFixed(2)}</p>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
            <p className="text-xs text-gray-500 uppercase">Invoiced All-Time</p>
            <p className="text-3xl font-bold text-white">${totalAllTime.toFixed(2)}</p>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
            <p className="text-xs text-gray-500 uppercase">Total Invoices</p>
            <p className="text-3xl font-bold text-white">{rows.length}</p>
          </div>
        </div>

        {/* Active/Archived is a URL param (?view=), not client state, so the
            filtered table is still rendered server-side straight from
            Supabase like the rest of this page - a paid invoice needs no
            extra step to "move" itself into the archive, it just stops
            matching the Active filter (paid_at/archived_at both null). */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-1 gap-1 self-start">
            <Link
              href="/invoices?view=active"
              className={`text-sm px-3 py-1.5 rounded-md transition whitespace-nowrap ${
                view === 'active' ? 'bg-orange-500 text-white font-medium' : 'text-gray-400 hover:text-white'
              }`}
            >
              Active Invoices ({activeRows.length})
            </Link>
            <Link
              href="/invoices?view=archived"
              className={`text-sm px-3 py-1.5 rounded-md transition whitespace-nowrap ${
                view === 'archived' ? 'bg-orange-500 text-white font-medium' : 'text-gray-400 hover:text-white'
              }`}
            >
              Archived Invoices ({archivedRows.length})
            </Link>
          </div>
          <div className="text-right">
            <p className="text-xs text-gray-500 uppercase">
              {view === 'archived' ? 'Total Collected (Archived)' : 'Total Pending Revenue'}
            </p>
            <p className={`text-2xl font-bold ${view === 'archived' ? 'text-green-400' : 'text-orange-400'}`}>
              ${(view === 'archived' ? collectedTotal : pendingTotal).toFixed(2)}
            </p>
          </div>
        </div>

        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-4 sm:px-6 py-4 border-b border-zinc-800">
            <h2 className="text-lg font-semibold text-orange-400">
              {view === 'archived' ? 'Archived Invoices' : 'Active Invoices'}
            </h2>
            <p className="text-xs text-gray-500 mt-1">
              {view === 'archived'
                ? 'Paid (or manually archived) - tucked away until you need them.'
                : 'Unpaid and awaiting payment, most recent first.'}
            </p>
          </div>
          {/* Table + horizontal scroll below sm: no amount of compacting keeps an
              8-column row with this many action buttons under a phone's width,
              and worse, the scrollbar-visibility fix a few rows down doesn't
              actually work on iOS Safari - it ignores ::-webkit-scrollbar
              styling for touch-scrolled elements, and doesn't support
              scrollbar-width at all, so there's no way to see or discover
              there's more to scroll to on an iPhone. Below sm:, a stacked
              card per invoice (see the sm:hidden block after this one) avoids
              horizontal scrolling entirely - the exact same action components,
              just with a full phone width to flex-wrap into instead of
              competing for space in one table row. */}
          <div className="hidden sm:block overflow-x-auto [scrollbar-width:thin] [scrollbar-color:theme(colors.zinc.700)_theme(colors.zinc.900)] [&::-webkit-scrollbar]:h-2 [&::-webkit-scrollbar-track]:bg-zinc-900 [&::-webkit-scrollbar-thumb]:bg-zinc-700 [&::-webkit-scrollbar-thumb]:rounded-full">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500 border-b border-zinc-800">
                  <th className="px-3 sm:px-4 py-2">Date</th>
                  <th className="px-2 py-2">Invoice #</th>
                  <th className="px-2 py-2">Customer</th>
                  <th className="px-2 py-2">Unit</th>
                  <th className="px-2 py-2 text-right">Total</th>
                  <th className="px-2 py-2">Status</th>
                  <th className="px-2 py-2">Sent</th>
                  <th className="px-2 py-2">Payment</th>
                  <th className="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {visibleRows.map((r, i) => (
                  <Fragment key={r.id}>
                  {i === paymentPlanDividerIndex && (
                    <tr>
                      <td colSpan={9} className="px-3 sm:px-4 pt-4 pb-2">
                        <p className="text-xs text-blue-400 uppercase tracking-wider font-semibold">
                          Payment Plans ({planActiveRows.length})
                        </p>
                      </td>
                    </tr>
                  )}
                  <tr className="hover:bg-zinc-800/40">
                    <td className="px-3 sm:px-4 py-2 text-gray-300 whitespace-nowrap">
                      {new Date(r.date).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: '2-digit' })}
                    </td>
                    <td className="px-2 py-2 text-gray-300 whitespace-nowrap">{r.invoiceNumber}</td>
                    <td className="px-2 py-2 font-medium max-w-[140px] truncate" title={r.customerName}>
                      {r.customerName}
                    </td>
                    <td className="px-2 py-2 max-w-[140px] truncate">
                      {r.unitId && r.unitLabel ? (
                        r.unitLinkable ? (
                          <Link
                            href={`/?customer=${r.customerId}&open=${r.unitId}`}
                            className="text-orange-400 hover:text-orange-300 underline"
                            title={`Open ${r.unitLabel} in the repair queue`}
                          >
                            {r.unitLabel}
                          </Link>
                        ) : (
                          <span className="text-gray-400" title="Already picked up">{r.unitLabel}</span>
                        )
                      ) : (
                        <span className="text-gray-600">—</span>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right font-bold text-orange-400 whitespace-nowrap">${r.amount.toFixed(2)}</td>
                    <td className="px-2 py-2 text-gray-400 capitalize">{r.status}</td>
                    <td className="px-2 py-2 text-gray-400 whitespace-nowrap">
                      {r.sentAt ? (
                        <span className="text-green-400" title={`Sent to ${r.sentTo}`}>
                          {new Date(r.sentAt).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })}
                        </span>
                      ) : (
                        <span className="text-gray-600">Not Sent</span>
                      )}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1">
                        {r.paidAt ? (
                          <span
                            className="text-xs px-1.5 py-0.5 rounded-full font-medium bg-green-500/20 text-green-400"
                            title={r.paidVia === 'stripe' ? 'Paid online via Stripe' : r.paidVia === 'square' ? 'Paid online via Square' : r.paidVia === 'zelle' ? 'Paid via Zelle, verified' : 'Marked paid manually'}
                          >
                            Paid
                          </span>
                        ) : r.zelleClaimReference ? (
                          <span
                            className="text-xs px-1.5 py-0.5 rounded-full font-medium bg-blue-500/20 text-blue-300"
                            title={`Customer claims paid via Zelle, ref ${r.zelleClaimReference} - needs verification`}
                          >
                            Zelle - Pending
                          </span>
                        ) : (
                          <span className="text-xs px-1.5 py-0.5 rounded-full font-medium bg-zinc-700 text-gray-300">
                            Unpaid
                          </span>
                        )}
                        {/* Surfaced here too (not just in the expandable
                            Payment Plan row below) so it's visible without
                            opening the row - this is exactly the status
                            Reliable Lawn Services' invoice email failed to
                            mention (see sendInvoiceEmail.ts), so it should
                            never be easy to overlook on this side either. */}
                        {!r.paidAt && r.paymentPlanOffered && !r.paymentPlan && (
                          <span
                            className="text-xs px-1.5 py-0.5 rounded-full font-medium bg-purple-500/20 text-purple-300"
                            title="Customer was offered a payment plan on this invoice and hasn't chosen a schedule yet"
                          >
                            Plan Offered
                          </span>
                        )}
                        {!r.paidAt && (
                          <DueDateForm
                            invoiceId={r.id}
                            dueDate={r.dueDate}
                            flagMissing={r.status === 'sent'}
                            action={setInvoiceDueDate}
                          />
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <div className="flex flex-wrap items-start justify-end gap-1.5">
                        <InvoiceActionButtons invoice={r} customers={mappedCustomers} />
                      </div>
                    </td>
                  </tr>
                  {(r.paymentPlan || r.paymentPlansEnabledForCustomer) && (
                    <tr className="bg-zinc-900/40">
                      <td colSpan={9} className="px-3 sm:px-4 pb-2.5">
                        <PaymentPlanSection
                          invoiceId={r.id}
                          isPaid={!!r.paidAt}
                          paymentPlansEnabledForCustomer={r.paymentPlansEnabledForCustomer}
                          paymentPlanOffered={r.paymentPlanOffered}
                          plan={r.paymentPlan}
                          startPlanAction={startPaymentPlan}
                          offerPlanAction={offerPaymentPlan}
                          generateLinkAction={generateInstallmentPaymentLink}
                          checkStatusAction={checkInstallmentPaymentStatus}
                          toggleManualPaidAction={toggleInstallmentManualPaid}
                        />
                      </td>
                    </tr>
                  )}
                  {r.payments.length > 0 && (
                    <tr className="bg-zinc-900/40">
                      <td colSpan={9} className="px-3 sm:px-4 pb-2.5">
                        <PaymentsSection amount={r.amount} payments={r.payments} isPaid={!!r.paidAt} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-6 py-8 text-gray-500 text-center">
                      {view === 'archived' ? 'No archived invoices yet.' : 'No active invoices - all caught up.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile: one card per invoice, full width to wrap into - see the
              comment above the table for why this exists as its own layout
              rather than just another breakpoint tweak on the table. */}
          <div className="sm:hidden divide-y divide-zinc-800">
            {visibleRows.map((r, i) => (
              <Fragment key={r.id}>
              {i === paymentPlanDividerIndex && (
                <p className="px-4 pt-4 pb-1 text-xs text-blue-400 uppercase tracking-wider font-semibold">
                  Payment Plans ({planActiveRows.length})
                </p>
              )}
              <div className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{r.invoiceNumber}</p>
                    <p className="text-xs text-gray-500">
                      {new Date(r.date).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: '2-digit' })}
                    </p>
                  </div>
                  <p className="text-lg font-bold text-orange-400 whitespace-nowrap">${r.amount.toFixed(2)}</p>
                </div>

                <p className="font-medium text-sm truncate" title={r.customerName}>{r.customerName}</p>

                {r.unitId && r.unitLabel && (
                  r.unitLinkable ? (
                    <Link
                      href={`/?customer=${r.customerId}&open=${r.unitId}`}
                      className="text-xs text-orange-400 hover:text-orange-300 underline inline-block"
                      title={`Open ${r.unitLabel} in the repair queue`}
                    >
                      {r.unitLabel}
                    </Link>
                  ) : (
                    <span className="text-xs text-gray-400 inline-block" title="Already picked up">{r.unitLabel}</span>
                  )
                )}

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span className="text-gray-400 capitalize">{r.status}</span>
                  {r.sentAt ? (
                    <span className="text-green-400" title={`Sent to ${r.sentTo}`}>
                      Sent {new Date(r.sentAt).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })}
                    </span>
                  ) : (
                    <span className="text-gray-600">Not Sent</span>
                  )}
                  {r.paidAt ? (
                    <span
                      className="px-1.5 py-0.5 rounded-full font-medium bg-green-500/20 text-green-400"
                      title={r.paidVia === 'stripe' ? 'Paid online via Stripe' : r.paidVia === 'square' ? 'Paid online via Square' : r.paidVia === 'zelle' ? 'Paid via Zelle, verified' : 'Marked paid manually'}
                    >
                      Paid
                    </span>
                  ) : r.zelleClaimReference ? (
                    <span
                      className="px-1.5 py-0.5 rounded-full font-medium bg-blue-500/20 text-blue-300"
                      title={`Customer claims paid via Zelle, ref ${r.zelleClaimReference} - needs verification`}
                    >
                      Zelle - Pending
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded-full font-medium bg-zinc-700 text-gray-300">Unpaid</span>
                  )}
                  {!r.paidAt && r.paymentPlanOffered && !r.paymentPlan && (
                    <span
                      className="px-1.5 py-0.5 rounded-full font-medium bg-purple-500/20 text-purple-300"
                      title="Customer was offered a payment plan on this invoice and hasn't chosen a schedule yet"
                    >
                      Plan Offered
                    </span>
                  )}
                  {!r.paidAt && (
                    <DueDateForm
                      invoiceId={r.id}
                      dueDate={r.dueDate}
                      flagMissing={r.status === 'sent'}
                      action={setInvoiceDueDate}
                    />
                  )}
                </div>

                <div className="flex flex-wrap items-start gap-1.5 pt-1">
                  <InvoiceActionButtons invoice={r} customers={mappedCustomers} />
                </div>

                {(r.paymentPlan || r.paymentPlansEnabledForCustomer) && (
                  <PaymentPlanSection
                    invoiceId={r.id}
                    isPaid={!!r.paidAt}
                    paymentPlansEnabledForCustomer={r.paymentPlansEnabledForCustomer}
                    paymentPlanOffered={r.paymentPlanOffered}
                    plan={r.paymentPlan}
                    startPlanAction={startPaymentPlan}
                    offerPlanAction={offerPaymentPlan}
                    generateLinkAction={generateInstallmentPaymentLink}
                    checkStatusAction={checkInstallmentPaymentStatus}
                    toggleManualPaidAction={toggleInstallmentManualPaid}
                  />
                )}
                {r.payments.length > 0 && <PaymentsSection amount={r.amount} payments={r.payments} isPaid={!!r.paidAt} />}
              </div>
              </Fragment>
            ))}
            {visibleRows.length === 0 && (
              <p className="px-6 py-8 text-gray-500 text-center text-sm">
                {view === 'archived' ? 'No archived invoices yet.' : 'No active invoices - all caught up.'}
              </p>
            )}
          </div>
        </div>
      </div>
    </main>
  )
}
