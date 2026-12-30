'use client'

import { useState, useTransition } from 'react'
import { saveCatalogItemCost } from '@/app/cost-match/actions'
import type { CostMatchItem } from '@/lib/costMatch/loadCostMatch'

const money = (n: number | null | undefined) => (n == null ? '—' : `$${n.toFixed(2)}`)

function marginText(retail: number | null, cost: number | null) {
  if (retail == null || cost == null || retail <= 0) return null
  return `${Math.round(((retail - cost) / retail) * 100)}% margin`
}

// One item on the admin-only /cost-match page. Tap a suggested supplier
// part (fills its dealer cost), or look up a part number, or type the
// cost straight in; then Save. Saved items drop off the list.
export default function CostMatchRow({ item }: { item: CostMatchItem }) {
  const [cost, setCost] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [lookupSku, setLookupSku] = useState('')
  const [lookupNote, setLookupNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [pending, startTransition] = useTransition()

  const pick = (sku: string, partCost: number | null) => {
    setPicked(sku)
    setError(null)
    setCost(partCost == null ? '' : partCost.toFixed(2))
  }

  const lookup = async () => {
    const sku = lookupSku.trim()
    if (!sku) return
    setLookupNote('Looking up…')
    try {
      const res = await fetch(`/api/parts-catalog/lookup?sku=${encodeURIComponent(sku)}`)
      const body = (await res.json()) as { match?: { description: string | null; cost: number | null } | null }
      if (!res.ok || !body.match) {
        setLookupNote(`${sku} isn't in the price list on file. Type the dealer cost below.`)
        setPicked(sku)
        return
      }
      const c = body.match.cost == null ? null : Number(body.match.cost)
      pick(sku, c)
      setLookupNote(`${sku}: ${body.match.description ?? ''}${c == null ? ' (no cost on file, type it below)' : ''}`)
    } catch {
      setLookupNote('Lookup failed. Type the dealer cost below.')
    }
  }

  const save = () => {
    setError(null)
    startTransition(async () => {
      const result = await saveCatalogItemCost(item.catalogItemId, cost)
      if (result.ok) setSaved(true)
      else setError(result.error)
    })
  }

  if (saved) {
    return (
      <div className="rounded-xl border border-emerald-700 bg-emerald-950/40 p-3 text-sm text-emerald-300">
        {item.sku} saved at ${Number(cost).toFixed(2)}.
      </div>
    )
  }

  const typedCost = cost.trim() === '' ? null : Number(cost.replace(/^\$/, ''))
  const margin = marginText(item.retail, Number.isFinite(typedCost) ? typedCost : null)

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 space-y-3">
      <div className="flex gap-3">
        <div className="w-20 h-20 shrink-0 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center p-1">
          {item.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.imageUrl} alt="" className="w-full h-full object-contain" />
          ) : (
            <span className="text-[10px] text-gray-600">No photo</span>
          )}
        </div>
        <div className="min-w-0">
          <p className="text-xs text-gray-500">{item.sku}</p>
          <p className="font-semibold text-white leading-snug">{item.name}</p>
          {item.specs && <p className="text-xs text-gray-400 mt-0.5">{item.specs}</p>}
          <p className="text-sm text-gray-300 mt-1">Your price {money(item.retail)}</p>
        </div>
      </div>

      {item.candidates.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[11px] uppercase tracking-wider text-gray-500">Best guesses</p>
          {item.candidates.map((c) => {
            const priceMatch = item.retail != null && c.list != null && Math.abs(c.list - item.retail) < 0.005
            return (
              <button
                key={c.rotarySku}
                type="button"
                onClick={() => pick(c.rotarySku, c.cost)}
                className={`w-full text-left rounded-lg border px-3 py-2 text-sm transition ${
                  picked === c.rotarySku ? 'border-[#f05100] bg-orange-950/40' : 'border-zinc-800 hover:border-zinc-600'
                }`}
              >
                <span className="font-mono text-amber-200">{c.rotarySku}</span>{' '}
                <span className="text-gray-200">{c.description ?? 'Not in the price list on file'}</span>
                <span className="block text-xs text-gray-400 mt-0.5">
                  Dealer {money(c.cost)} · List {money(c.list)}
                  {priceMatch && <span className="text-emerald-400"> · list matches your price</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}

      <div className="flex gap-2">
        <input
          value={lookupSku}
          onChange={(e) => setLookupSku(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && lookup()}
          placeholder="Or type a part #"
          inputMode="numeric"
          className="flex-1 min-w-0 bg-black border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
        />
        <button
          type="button"
          onClick={lookup}
          className="min-h-10 px-3 rounded-lg border border-zinc-600 text-sm text-gray-200 hover:border-zinc-400"
        >
          Look up
        </button>
      </div>
      {lookupNote && <p className="text-xs text-gray-400">{lookupNote}</p>}

      <div className="flex items-center gap-2">
        <label className="text-sm text-gray-300 shrink-0" htmlFor={`cost-${item.catalogItemId}`}>
          Dealer cost $
        </label>
        <input
          id={`cost-${item.catalogItemId}`}
          value={cost}
          onChange={(e) => setCost(e.target.value)}
          inputMode="decimal"
          placeholder="0.00"
          className="w-28 bg-black border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
        />
        <button
          type="button"
          onClick={save}
          disabled={pending || cost.trim() === ''}
          className="ml-auto min-h-10 px-4 rounded-lg bg-[#f05100] hover:bg-orange-500 disabled:opacity-40 text-sm font-semibold text-white"
        >
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
      {margin && <p className="text-xs text-gray-400">{margin} at your price</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  )
}
