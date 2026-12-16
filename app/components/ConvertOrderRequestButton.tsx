'use client'

import { useActionState } from 'react'
import { convertOrderRequestToInvoiceAction } from '../actions/orderRequests'

export default function ConvertOrderRequestButton({ id }: { id: string }) {
  const [state, formAction, isPending] = useActionState(convertOrderRequestToInvoiceAction, null)
  return (
    <form action={formAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={isPending} className="text-sm bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white font-medium px-4 py-2 rounded-lg">
        {isPending ? 'Converting...' : 'Convert to draft invoice'}
      </button>
      {state && !state.success && <p className="text-xs text-red-400 mt-1">{state.message}</p>}
    </form>
  )
}
