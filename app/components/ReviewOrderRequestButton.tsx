'use client'

import { useActionState } from 'react'
import { reviewOrderRequestAction } from '../actions/orderRequests'

export default function ReviewOrderRequestButton({ id }: { id: string }) {
  const [state, formAction, isPending] = useActionState(reviewOrderRequestAction, null)
  return (
    <form action={formAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={isPending} className="text-sm border border-zinc-700 hover:bg-zinc-800 px-4 py-2 rounded-lg disabled:opacity-50">
        {isPending ? 'Saving...' : 'Mark reviewed'}
      </button>
      {state && !state.success && <p className="text-xs text-red-400 mt-1">{state.message}</p>}
    </form>
  )
}
