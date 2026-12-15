'use client'

import { useActionState } from 'react'
import { rejectBotRequestAction } from '@/app/actions/botRequests'

type State = { success: boolean; message: string } | null

// Reject is one tap when there's nothing to say (the reason field is
// optional and starts empty) - the inline text input is always visible
// rather than hidden behind a toggle, so typing a reason first costs
// nothing extra either.
export default function BotRequestRejectForm({ requestId }: { requestId: string }) {
  const [state, formAction, isPending] = useActionState<State, FormData>(rejectBotRequestAction, null)

  if (state?.success) return <p className="text-xs text-gray-400">Rejected.</p>

  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="requestId" value={requestId} />
      <input
        name="reason"
        placeholder="Reason (optional)"
        className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs w-36 sm:w-48"
      />
      <button
        type="submit"
        disabled={isPending}
        className="text-sm border border-red-500/40 text-red-400 hover:bg-red-500/10 px-3 py-1.5 rounded-lg disabled:opacity-50"
      >
        {isPending ? 'Rejecting...' : 'Reject'}
      </button>
      {state && !state.success && <p className="text-xs text-red-400">{state.message}</p>}
    </form>
  )
}
