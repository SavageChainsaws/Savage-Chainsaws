import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSessionInfo } from '@/lib/supabase/server'
import { groupOrdersByCustomer, searchOrders } from '@/lib/orderHistory'
import ReorderPanel, { type ReorderOrder } from '../components/ReorderPanel'

type LineRow = {
  id: string
  position: number
  product_name: string
  part_number: string | null
  oem_part_number: string | null
  quantity: number
  unit_price: number | string | null
  line_kind: 'part' | 'labor'
}

type OrderRow = {
  id: string
  customer_id: string | null
  customer_name: string
  ordered_at: string
  reference: string
  supplier: string | null
  notes: string | null
  customers: { name: string } | { name: string }[] | null
  customer_order_lines: LineRow[] | null
}

function relatedName(value: OrderRow['customers']): string | null {
  if (!value) return null
  if (Array.isArray(value)) return value[0]?.name || null
  return value.name || null
}

function toOrder(row: OrderRow): ReorderOrder {
  const lines = [...(row.customer_order_lines || [])].sort((a, b) => a.position - b.position)
  return {
    id: row.id,
    customerId: row.customer_id,
    customerName: relatedName(row.customers) || row.customer_name,
    orderedAt: row.ordered_at,
    reference: row.reference,
    supplier: row.supplier,
    notes: row.notes,
    lines: lines.map(line => ({
      id: line.id,
      productName: line.product_name,
      partNumber: line.part_number,
      oemPartNumber: line.oem_part_number,
      quantity: Number(line.quantity),
      unitPrice: line.unit_price == null || line.unit_price === '' ? null : Number(line.unit_price),
      kind: line.line_kind === 'labor' ? 'labor' : 'part',
    })),
  }
}

export default async function ReorderPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>
}) {
  const { supabase, user, isAdmin } = await getSessionInfo()
  if (!user || !isAdmin) redirect('/login')

  const params = await searchParams
  const query = (params.q || '').trim()

  const { data, error } = await supabase
    .from('customer_orders')
    .select('id, customer_id, customer_name, ordered_at, reference, supplier, notes, customers(name), customer_order_lines(id, position, product_name, part_number, oem_part_number, quantity, unit_price, line_kind)')
    .order('ordered_at', { ascending: false })
    .limit(500)

  return (
    <main className="min-h-screen bg-zinc-950 text-white p-4 sm:p-6 md:p-10">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img src="/images/logo.png" alt="" className="h-10 w-10 object-contain" />
            <div>
              <h1 className="text-2xl font-bold">
                SAVAGE <span className="text-orange-500">CHAINSAWS</span>
              </h1>
              <p className="text-sm text-gray-400">Reorder — internal. Part numbers stay on this page.</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/invoices" className="border border-zinc-700 hover:border-orange-500 text-sm px-4 py-2 rounded-lg">
              Invoices
            </Link>
            <Link href="/" className="border border-zinc-700 hover:border-orange-500 text-sm px-4 py-2 rounded-lg">
              ← Dashboard
            </Link>
          </div>
        </div>

        {error ? (
          <div className="bg-zinc-900 border border-red-500/40 rounded-xl p-4 text-sm text-red-200">
            <p>Order history is not available yet ({error.message}).</p>
            <p className="mt-2 text-gray-300">
              Apply <code className="text-orange-200">supabase/migrations/20261209143000_customer_order_history.sql</code> to the Savage Chainsaws database, then reload this page.
            </p>
          </div>
        ) : (
          <ReorderPanel
            query={query}
            groups={groupOrdersByCustomer(searchOrders((data || []).map(row => toOrder(row as OrderRow)), query)).map(group => ({
              customerId: group.customerId,
              customerName: group.customerName,
              orders: group.orders,
            }))}
          />
        )}
      </div>
    </main>
  )
}
