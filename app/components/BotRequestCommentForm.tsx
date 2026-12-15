'use client'

import { useActionState } from 'react'
import { addJessBotRequestCommentAction } from '@/app/actions/botRequests'

type State = { success: boolean; message: string } | null

// A plain reply in an open thread (detail view only) - no status change.
export default function BotRequestCommentForm({ requestId }: { requestId: string }) {
  const [state, formAction, isPending] = useActionState<State, FormData>(addJessBotRequestCommentAction, null)

  return (
    <form action={formAction} className="flex flex-col gap-2 mt-2">
      <input type="hidden" name="requestId" value={requestId} />
      <textarea name="body" required rows={2} placeholder="Reply in this thread..." className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-sm" />
      <div>
        <button
          type="submit"
          disabled={isPending}
          className="text-sm border border-zinc-600 hover:border-orange-500 px-3 py-1.5 rounded-lg disabled:opacity-50"
        >
          {isPending ? 'Sending...' : 'Reply'}
        </button>
      </div>
      {state && !state.success && <p className="text-xs text-red-400">{state.message}</p>}
    </form>
  )
}
