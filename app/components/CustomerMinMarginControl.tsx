'use client'

import { useActionState, useState } from 'react'
import { updateCustomerMinMarginAction } from '../actions/orderMargin'

const PRESETS = [30, 35, 40, 45]

export default function CustomerMinMarginControl({
  customerId,
  currentMarginPct,
}: {
  customerId: string
  currentMarginPct: number | null
}) {
  const [state, action, pending] = useActionState(updateCustomerMinMarginAction, null)
  const [value, setValue] = useState(currentMarginPct == null ? '' : String(currentMarginPct))

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 mb-4">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-orange-400">Set Minimum Margin</h3>
          <p className="text-xs text-gray-500 mt-1 max-w-xl">
            Automatically prices non-OEM items at cost ÷ (1 - margin) rounded up to .99, capped at published list
            price. Items without a saved cost keep their default catalog price.
          </p>
        </div>
        <p className="text-xs text-gray-400">
          {currentMarginPct == null ? 'Using default catalog prices' : `Current minimum: ${currentMarginPct}%`}
        </p>
      </div>

      <form action={action} className="space-y-3">
        <input type="hidden" name="customer_id" value={customerId} />
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setValue(String(preset))}
              className={`text-xs px-2.5 py-1.5 rounded-lg border transition ${
                value === String(preset)
                  ? 'bg-orange-600 border-orange-600 text-white'
                  : 'border-zinc-700 text-gray-300 hover:border-orange-500 hover:bg-zinc-800'
              }`}
            >
              {preset}%
            </button>
          ))}
          <button
            type="button"
            onClick={() => setValue('')}
            className={`text-xs px-2.5 py-1.5 rounded-lg border transition ${
              value === ''
                ? 'bg-zinc-700 border-zinc-600 text-white'
                : 'border-zinc-700 text-gray-300 hover:border-orange-500 hover:bg-zinc-800'
            }`}
          >
            Use Default Catalog Price
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-gray-500" htmlFor="min-margin-pct">
            Minimum margin
          </label>
          <div className="flex items-center gap-1">
            <input
              id="min-margin-pct"
              name="min_margin_pct"
              type="number"
              inputMode="decimal"
              min={0}
              max={94.99}
              step={0.01}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="e.g. 40"
              className="w-24 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500"
            />
            <span className="text-sm text-gray-400">%</span>
          </div>
          <button
            type="submit"
            disabled={pending}
            className="bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2 rounded-lg"
          >
            {pending ? 'Saving...' : 'Save'}
          </button>
        </div>
        {state && <p className={`text-xs ${state.success ? 'text-green-400' : 'text-red-400'}`}>{state.message}</p>}
      </form>
    </div>
  )
}
