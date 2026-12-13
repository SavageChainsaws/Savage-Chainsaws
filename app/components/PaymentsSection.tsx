// Read-only display of payments recorded against an invoice (via
// invoice_payments - see docs/bot-api.md's POST .../payments) and the
// resulting balance due. There's no admin-side "add a payment" form here
// on purpose: for now, recording one is a bot-API-only action; this just
// surfaces what App Bot/Stem already recorded so Jesse doesn't have to
// open the PDF to see it.
export default function PaymentsSection({
  amount,
  payments,
  isPaid,
}: {
  amount: number
  payments: { amount: number; method: string; paidOn: string; note: string | null }[]
  isPaid: boolean
}) {
  if (payments.length === 0) return null

  const paid = payments.reduce((sum, p) => sum + p.amount, 0)
  const balance = Math.round((amount - paid) * 100) / 100

  return (
    <details className="mt-1">
      <summary className="text-xs cursor-pointer list-none inline-flex items-center gap-1.5">
        <span className="px-2 py-0.5 rounded-full font-medium bg-green-500/20 text-green-400">
          {payments.length} Payment{payments.length > 1 ? 's' : ''} - ${paid.toFixed(2)} paid
          {!isPaid && balance > 0 && <span className="text-orange-300"> - ${balance.toFixed(2)} balance</span>}
        </span>
      </summary>
      <div className="mt-2 space-y-1.5">
        {payments.map((p, i) => (
          <div key={i} className="flex flex-wrap items-center justify-between gap-2 bg-zinc-800/40 border border-zinc-800 rounded-lg px-3 py-1.5">
            <div className="text-xs">
              <span className="font-medium">${p.amount.toFixed(2)}</span>
              <span className="text-gray-400"> - {p.method}</span>
              <span className="text-gray-500"> - {new Date(p.paidOn + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
              {p.note && <span className="text-gray-500"> ({p.note})</span>}
            </div>
          </div>
        ))}
      </div>
    </details>
  )
}
