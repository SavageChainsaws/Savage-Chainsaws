import { redirect } from 'next/navigation'
import Link from 'next/link'
import { getSessionInfo } from '@/lib/supabase/server'
import { formatEasternTime } from '@/lib/dates'
import ReviewOrderRequestButton from '../../components/ReviewOrderRequestButton'
import ApproveOrderRequestButton from '../../components/ApproveOrderRequestButton'
import DeclineOrderRequestForm from '../../components/DeclineOrderRequestForm'
import ConvertOrderRequestButton from '../../components/ConvertOrderRequestButton'
import { formatCatalogItemPrice, formatOrderLineTotal, formatOrderSubtotal, isQuoteOnRequestPrice } from '@/lib/orderPage/pricing'

type LineFlag = { rule: string; message: string; observed_qty: number; threshold: number; history: number[] }

// Admin-only detail page for one order request (spec 7). Every piece of
// customer-supplied text here (submitter_name, customer_notes, a line's
// name/specs) is rendered as plain JSX text, never dangerouslySetInnerHTML
// and never markdown - React escapes it automatically, which is exactly
// the "render as escaped plain text everywhere" rule spec 7.1 asks for.
export default async function OrderRequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { supabase, user, isAdmin } = await getSessionInfo()
  if (!user || !isAdmin) redirect('/login')

  const { data: order } = await supabase
    .from('order_requests')
    .select(
      'id, request_number, customer_id, submitted_via, link_label, submitter_name, submitter_email, submitted_by_phone, status, priority, flagged, flag_reasons, anomaly_checked_at, anomaly_check_error, customer_notes, tax_rate, est_subtotal, est_tax, est_total, admin_notes, converted_invoice_id, submitted_at, reviewed_at, decided_at, customers(name)'
    )
    .eq('id', id)
    .maybeSingle()
  if (!order) redirect('/bot-requests?tab=orders')

  const { data: items } = await supabase
    .from('order_request_items')
    .select('id, sku, name, specs, qty, unit_price, line_total, flagged, flags, created_at')
    .eq('order_request_id', id)
    .order('created_at')

  const customer = Array.isArray(order.customers) ? order.customers[0] : order.customers
  const submittedBy = order.link_label || order.submitter_name || 'Customer'
  const isTerminal = order.status === 'converted' || order.status === 'declined'
  const pricedLines = (items || []).map((line) => ({ price: Number(line.unit_price), qty: Number(line.qty) }))
  const quoteOnly = pricedLines.length > 0 && pricedLines.every((line) => isQuoteOnRequestPrice(line.price))
  const mixedQuote = pricedLines.some((line) => isQuoteOnRequestPrice(line.price)) && !quoteOnly
  const subtotalLabel = formatOrderSubtotal(pricedLines)
  const totalLabel = quoteOnly
    ? subtotalLabel
    : mixedQuote
      ? `$${Number(order.est_total).toFixed(2)} (+ quoted items)`
      : `$${Number(order.est_total).toFixed(2)}`

  return (
    <div className="min-h-screen bg-zinc-950 text-white p-4 sm:p-8 max-w-2xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-xl font-semibold">Order request {order.request_number}</h1>
        <Link href="/bot-requests?tab=orders" className="text-sm text-gray-400 hover:text-white">
          &larr; Orders inbox
        </Link>
      </div>

      {order.flagged && (
        <div className="mb-4 bg-amber-500/10 border border-amber-500/40 rounded-lg p-3">
          <p className="text-sm font-semibold text-amber-400">Double-check before ordering</p>
          <ul className="list-disc list-inside text-xs text-amber-300 mt-1 space-y-0.5">
            {((order.flag_reasons as string[]) || []).map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 mb-4 space-y-1">
        <p className="text-sm">
          <span className="text-gray-500">Customer:</span> {customer?.name || (order.submitted_via === 'catalog' ? order.submitter_name || 'Public catalog' : 'Unknown')}
        </p>
        <p className="text-sm">
          <span className="text-gray-500">Submitted by:</span> {submittedBy}
          {order.submitted_via && <span className="text-gray-600"> (via {order.submitted_via})</span>}
        </p>
        {order.submitter_email && (
          <p className="text-sm">
            <span className="text-gray-500">Email:</span> {order.submitter_email}
          </p>
        )}
        {order.submitted_by_phone && (
          <p className="text-sm">
            <span className="text-gray-500">Phone:</span> {order.submitted_by_phone}
          </p>
        )}
        <p className="text-sm">
          <span className="text-gray-500">Submitted:</span> {formatEasternTime(order.submitted_at)}
        </p>
        <p className="text-sm">
          <span className="text-gray-500">Status:</span> {order.status}
        </p>
      </div>

      <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden mb-4">
        <table className="w-full text-sm">
          <thead className="bg-zinc-800/60 text-xs text-gray-400">
            <tr>
              <th className="text-left px-3 py-2">Item</th>
              <th className="text-right px-3 py-2">Qty</th>
              <th className="text-right px-3 py-2">Price</th>
              <th className="text-right px-3 py-2">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800">
            {(items || []).map((line) => (
              <tr key={line.id} className={line.flagged ? 'bg-amber-500/5' : undefined}>
                <td className="px-3 py-2">
                  <p>{line.name}</p>
                  {line.specs && <p className="text-xs text-gray-500">{line.specs}</p>}
                  <p className="text-xs text-gray-600">SKU {line.sku}</p>
                  {line.flagged &&
                    ((line.flags as LineFlag[]) || []).map((f, i) => (
                      <p key={i} className="text-xs text-amber-400 mt-0.5">
                        {f.message}
                      </p>
                    ))}
                </td>
                <td className="text-right px-3 py-2">{line.qty}</td>
                <td className="text-right px-3 py-2">{formatCatalogItemPrice(Number(line.unit_price))}</td>
                <td className="text-right px-3 py-2">{formatOrderLineTotal(Number(line.unit_price), Number(line.qty))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="px-3 py-3 border-t border-zinc-800 text-sm text-right space-y-0.5">
          <p className="text-gray-400">Subtotal: {subtotalLabel}</p>
          <p className="text-gray-400">Tax ({order.tax_rate}%): {quoteOnly ? 'Quoted on request' : `$${Number(order.est_tax).toFixed(2)}`}</p>
          <p className="font-semibold">Total: {totalLabel}</p>
        </div>
      </div>

      {order.customer_notes && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 mb-4">
          <p className="text-xs text-gray-500 mb-1">Customer notes</p>
          <p className="text-sm whitespace-pre-wrap">{order.customer_notes}</p>
        </div>
      )}

      {order.anomaly_check_error && (
        <p className="text-xs text-gray-600 mb-4">Anomaly check did not run: {order.anomaly_check_error}</p>
      )}

      {order.admin_notes && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 mb-4">
          <p className="text-xs text-gray-500 mb-1">Admin notes</p>
          <p className="text-sm whitespace-pre-wrap">{order.admin_notes}</p>
        </div>
      )}

      {!isTerminal && (
        <div className="flex flex-wrap gap-2">
          {order.status === 'new' && <ReviewOrderRequestButton id={order.id} />}
          <ApproveOrderRequestButton id={order.id} />
          <ConvertOrderRequestButton id={order.id} />
          <DeclineOrderRequestForm id={order.id} />
        </div>
      )}
      {order.converted_invoice_id && (
        <p className="text-sm text-green-400 mt-3">
          Converted to a draft invoice. <Link href="/invoices" className="underline">View invoices</Link>
        </p>
      )}
    </div>
  )
}
