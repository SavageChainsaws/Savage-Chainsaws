'use client'

import { useActionState, useState } from 'react'
import Link from 'next/link'
import { saveReorderDraft, type ReorderDraftState } from '../actions/reorderDraft'

export type ReorderLine = {
  id: string
  productName: string
  partNumber: string | null
  oemPartNumber: string | null
  quantity: number
  unitPrice: number | null
  kind: 'part' | 'labor'
}

export type ReorderOrder = {
  id: string
  customerId: string | null
  customerName: string
  orderedAt: string
  reference: string
  supplier: string | null
  notes: string | null
  lines: ReorderLine[]
}

export type ReorderGroup = {
  customerId: string | null
  customerName: string
  orders: ReorderOrder[]
}

function money(value: number | null): string {
  if (value == null) return 'Price unknown'
  return `$${value.toFixed(2)}`
}

function ReorderForm({ order }: { order: ReorderOrder }) {
  const [state, formAction, pending] = useActionState<ReorderDraftState, FormData>(saveReorderDraft, null)

  return (
    <form action={formAction} className="mt-3 space-y-3 border-t border-zinc-800 pt-3">
      <input type="hidden" name="customer_id" value={order.customerId || ''} />
      <p className="text-xs text-gray-400">
        Edit quantities and prices, then save a draft. Part numbers stay on this page. Nothing is emailed, texted, or charged.
      </p>
      <div className="space-y-2">
        {order.lines.map(line => (
          <div key={line.id} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_7rem] bg-zinc-950/60 border border-zinc-800 rounded-lg p-2">
            <div>
              <label className="block text-[11px] text-gray-500 mb-1" htmlFor={`desc-${line.id}`}>Description on the invoice</label>
              <input
                id={`desc-${line.id}`}
                name="line_description"
                defaultValue={line.productName}
                required
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm"
              />
              <p className="text-[11px] text-amber-200/80 mt-1">
                Internal{line.partNumber ? ` part # ${line.partNumber}` : ' part # unknown'}
                {line.oemPartNumber ? ` · OEM ${line.oemPartNumber}` : ''}
                {line.kind === 'labor' ? ' · labor' : ''}
              </p>
              <input type="hidden" name="line_part_number" value={line.partNumber || ''} />
              <input type="hidden" name="line_oem_part_number" value={line.oemPartNumber || ''} />
              <input type="hidden" name="line_kind" value={line.kind} />
            </div>
            <div>
              <label className="block text-[11px] text-gray-500 mb-1" htmlFor={`qty-${line.id}`}>Qty</label>
              <input
                id={`qty-${line.id}`}
                name="line_quantity"
                type="number"
                min={1}
                step={1}
                defaultValue={line.quantity}
                required
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-[11px] text-gray-500 mb-1" htmlFor={`price-${line.id}`}>Unit price</label>
              <input
                id={`price-${line.id}`}
                name="line_price"
                type="number"
                min={0}
                step="0.01"
                defaultValue={line.unitPrice ?? ''}
                placeholder="Enter price"
                required
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm"
              />
            </div>
          </div>
        ))}
      </div>
      {state?.ok === false && (
        <p className="text-sm text-red-300" role="alert">{state.error}</p>
      )}
      {state?.ok === true && (
        <p className="text-sm text-green-300" role="status">
          Draft {state.invoiceNumber} saved. Nothing was sent. It is in{' '}
          <Link href="/invoices" className="underline text-orange-300">Invoices</Link> when you want to review it.
        </p>
      )}
      <button
        type="submit"
        disabled={pending || !order.customerId}
        className="bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2 rounded-lg"
      >
        {pending ? 'Saving draft…' : 'Save draft invoice'}
      </button>
    </form>
  )
}

export default function ReorderPanel({ groups, query }: { groups: ReorderGroup[]; query: string }) {
  const [openId, setOpenId] = useState<string | null>(null)

  return (
    <div className="space-y-4">
      <form method="get" className="flex flex-col sm:flex-row gap-2" role="search">
        <label className="sr-only" htmlFor="reorder-search">Search customers, products, or part numbers</label>
        <input
          id="reorder-search"
          name="q"
          defaultValue={query}
          placeholder="Customer, product, or part number"
          className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
        />
        <button type="submit" className="bg-orange-600 hover:bg-orange-500 text-white text-sm font-medium px-4 py-2 rounded-lg">
          Search
        </button>
      </form>

      {groups.length === 0 ? (
        <p className="text-sm text-gray-400">
          {query ? `No orders match “${query}”.` : 'No order history yet.'}
        </p>
      ) : (
        groups.map(group => (
          <section key={group.customerId || group.customerName} className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
            <header className="px-4 py-3 border-b border-zinc-800">
              <h2 className="text-lg font-semibold text-orange-400">{group.customerName}</h2>
              <p className="text-xs text-gray-500">{group.orders.length} order{group.orders.length === 1 ? '' : 's'}, most recent first</p>
            </header>
            <div className="divide-y divide-zinc-800">
              {group.orders.map(order => (
                <article key={order.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">
                        {order.reference}
                        <span className="text-gray-500 font-normal">
                          {' '}· {new Date(order.orderedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
                        </span>
                      </p>
                      {order.supplier && (
                        <p className="text-[11px] text-amber-200/80">Supplier (internal): {order.supplier}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setOpenId(openId === order.id ? null : order.id)}
                      className="border border-zinc-600 hover:border-orange-500 text-sm px-3 py-1.5 rounded-lg"
                    >
                      {openId === order.id ? 'Close' : 'Reorder'}
                    </button>
                  </div>
                  <ul className="mt-2 space-y-1">
                    {order.lines.map(line => (
                      <li key={line.id} className="text-sm text-gray-200 flex flex-wrap gap-x-3 gap-y-0.5">
                        <span>{line.productName}</span>
                        <span className="text-gray-500">qty {line.quantity}</span>
                        <span className="text-gray-500">{money(line.unitPrice)}</span>
                        {line.partNumber && <span className="text-[11px] text-amber-200/80">part {line.partNumber}</span>}
                      </li>
                    ))}
                  </ul>
                  {order.notes && <p className="mt-2 text-xs text-gray-500 whitespace-pre-wrap">{order.notes}</p>}
                  {openId === order.id && <ReorderForm order={order} />}
                </article>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  )
}
