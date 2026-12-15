'use client'

import { useActionState, useState } from 'react'
import { askBotRequestInfoAction } from '@/app/actions/botRequests'

type State = { success: boolean; message: string } | null

// "Ask for info" inherently needs a question typed in - the box starts
// collapsed (a small toggle link) so the card isn't cluttered with an
// always-open textarea on every pending request, but opening it is a
// single tap away.
export default function BotRequestAskInfoForm({ requestId }: { requestId: string }) {
  const [state, formAction, isPending] = useActionState<State, FormData>(askBotRequestInfoAction, null)
  const [open, setOpen] = useState(false)

  if (state?.success) return <p className="text-xs text-gray-400">Question sent.</p>

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-sm border border-zinc-600 hover:border-orange-500 px-3 py-1.5 rounded-lg">
        Ask for info
      </button>
    )
  }

  return (
    <form action={formAction} className="flex flex-col gap-2 w-full sm:max-w-sm">
      <input type="hidden" name="requestId" value={requestId} />
      <textarea
        name="question"
        required
        rows={2}
        placeholder="What do you need to know before deciding?"
        className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm"
      />
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={isPending}
          className="text-sm border border-amber-500/40 text-amber-400 hover:bg-amber-500/10 px-3 py-1.5 rounded-lg disabled:opacity-50"
        >
          {isPending ? 'Sending...' : 'Send'}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="text-xs text-gray-500 hover:text-gray-300">
          Cancel
        </button>
      </div>
      {state && !state.success && <p className="text-xs text-red-400">{state.message}</p>}
    </form>
  )
}
