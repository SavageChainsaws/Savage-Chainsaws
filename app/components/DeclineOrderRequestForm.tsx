'use client'

import { useActionState, useState } from 'react'
import { declineOrderRequestAction } from '../actions/orderRequests'

export default function DeclineOrderRequestForm({ id }: { id: string }) {
  const [isOpen, setIsOpen] = useState(false)
  const [state, formAction, isPending] = useActionState(declineOrderRequestAction, null)

  if (!isOpen) {
    return (
      <button type="button" onClick={() => setIsOpen(true)} className="text-sm border border-red-900 text-red-400 hover:bg-red-950/40 px-4 py-2 rounded-lg">
        Decline
      </button>
    )
  }

  return (
    <form action={formAction} className="flex-1 min-w-[220px] flex gap-2">
      <input type="hidden" name="id" value={id} />
      <input
        name="admin_notes"
        placeholder="Reason (optional)"
        className="flex-1 min-w-0 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
      />
      <button type="submit" disabled={isPending} className="shrink-0 text-sm bg-red-700 hover:bg-red-600 disabled:opacity-50 text-white px-4 py-2 rounded-lg">
        {isPending ? 'Saving...' : 'Confirm decline'}
      </button>
      {state && !state.success && <p className="text-xs text-red-400 mt-1">{state.message}</p>}
    </form>
  )
}
