'use client'

import { useActionState } from 'react'
import { approveOrderRequestAction } from '../actions/orderRequests'

export default function ApproveOrderRequestButton({ id }: { id: string }) {
  const [state, formAction, isPending] = useActionState(approveOrderRequestAction, null)
  return (
    <form action={formAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={isPending} className="text-sm bg-green-700 hover:bg-green-600 disabled:opacity-50 text-white px-4 py-2 rounded-lg">
        {isPending ? 'Saving...' : 'Approve'}
      </button>
      {state && (
        <p className={`text-xs mt-1 ${state.success ? 'text-green-400' : 'text-red-400'}`}>{state.message}</p>
      )}
    </form>
  )
}
