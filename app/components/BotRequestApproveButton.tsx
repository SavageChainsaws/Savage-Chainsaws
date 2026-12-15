'use client'

import { useActionState, useEffect, useState } from 'react'
import { approveBotRequestAction, revertBotRequestApprovalAction } from '@/app/actions/botRequests'

type State = { success: boolean; message: string } | null

const UNDO_WINDOW_SECONDS = 10

// One tap, no confirmation dialog, no typing - the form carries only the
// hidden requestId field. On success, shows a 10-second "Undo" button in
// its place (client-side countdown only for display - the server action
// re-checks the real window and the real status before actually
// reverting anything, see app/actions/botRequests.ts).
export default function BotRequestApproveButton({ requestId }: { requestId: string }) {
  const [approveState, approveAction, approvePending] = useActionState<State, FormData>(approveBotRequestAction, null)
  const [revertState, revertAction, revertPending] = useActionState<State, FormData>(revertBotRequestApprovalAction, null)
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)

  // Starting the countdown the moment approveState flips to success is an
  // "adjust state when a prop/state changes" case, not a side effect on an
  // external system - done during render via the previous-value-in-a-ref
  // comparison React's own docs recommend for this, not inside a
  // useEffect body (which the react-hooks lint rule flags here, since a
  // synchronous setState there causes an extra cascading render for
  // nothing this already-rendering pass couldn't do itself).
  const [lastSeenApproveState, setLastSeenApproveState] = useState(approveState)
  if (approveState !== lastSeenApproveState) {
    setLastSeenApproveState(approveState)
    if (approveState?.success) setSecondsLeft(UNDO_WINDOW_SECONDS)
  }

  useEffect(() => {
    if (secondsLeft === null || secondsLeft <= 0) return
    const t = setTimeout(() => setSecondsLeft(s => (s === null ? null : s - 1)), 1000)
    return () => clearTimeout(t)
  }, [secondsLeft])

  if (revertState?.success) {
    return <p className="text-xs text-gray-400">Approval undone.</p>
  }

  if (secondsLeft !== null && secondsLeft > 0) {
    return (
      <form action={revertAction} className="flex items-center gap-2">
        <input type="hidden" name="requestId" value={requestId} />
        <span className="text-xs text-green-400">Approved ✓</span>
        <button
          type="submit"
          disabled={revertPending}
          className="text-xs border border-amber-500/40 text-amber-400 hover:bg-amber-500/10 px-2 py-1 rounded-lg disabled:opacity-50"
        >
          Undo ({secondsLeft}s)
        </button>
      </form>
    )
  }

  if (approveState?.success) {
    return <span className="text-xs text-green-400">Approved ✓</span>
  }

  return (
    <form action={approveAction}>
      <input type="hidden" name="requestId" value={requestId} />
      <button
        type="submit"
        disabled={approvePending}
        className="bg-green-600 hover:bg-green-500 disabled:opacity-50 text-white text-sm font-semibold px-4 py-2 rounded-lg transition"
      >
        {approvePending ? 'Approving...' : 'Approve'}
      </button>
      {approveState && !approveState.success && <p className="text-xs text-red-400 mt-1">{approveState.message}</p>}
    </form>
  )
}
