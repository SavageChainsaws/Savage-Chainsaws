import Link from 'next/link'
import { SafeMarkdown } from '@/lib/markdown'
import { formatAge, formatDate } from '@/lib/dates'
import { botRequestFromBotLabel, containsRedFlagInstruction, isClosedStatus, type BotRequestStatus } from '@/lib/bot/requestRules'
import BotRequestApproveButton from './BotRequestApproveButton'
import BotRequestRejectForm from './BotRequestRejectForm'
import BotRequestAskInfoForm from './BotRequestAskInfoForm'
import BotRequestCommentForm from './BotRequestCommentForm'

type Comment = { id: string; created_at: string; author_type: 'bot' | 'claude' | 'jess'; author_name: string; body: string }

export type BotRequestRow = {
  id: string
  created_at: string
  updated_at: string
  from_bot: string
  title: string
  body: string
  category: string
  priority: string
  touches: string[]
  status: string
  claude_response: string | null
  pr_url: string | null
  commit_sha: string | null
  links: { label: string; url: string }[] | null
}

const STATUS_BADGE: Record<string, string> = {
  pending_approval: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  approved: 'bg-blue-500/15 text-blue-400 border-blue-500/30',
  in_progress: 'bg-purple-500/15 text-purple-400 border-purple-500/30',
  needs_info: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  done: 'bg-green-500/15 text-green-400 border-green-500/30',
  rejected: 'bg-zinc-700/40 text-gray-400 border-zinc-600',
}

const STATUS_LABEL: Record<string, string> = {
  pending_approval: 'Pending Approval',
  approved: 'Approved - waiting for Claude',
  in_progress: 'Claude is working on it',
  needs_info: 'Needs Info',
  done: 'Done',
  rejected: 'Rejected',
}

const PRIORITY_BADGE: Record<string, string> = {
  urgent: 'bg-red-500/20 text-red-400 border-red-500/40',
  high: 'bg-orange-500/20 text-orange-400 border-orange-500/40',
  normal: 'border-zinc-600 text-gray-400',
  low: 'border-zinc-700 text-gray-500',
}

function TouchChip({ touch }: { touch: string }) {
  return (
    <span className="text-[0.65rem] uppercase tracking-wide border border-amber-500/40 text-amber-300 bg-amber-500/5 rounded px-1.5 py-0.5">
      {touch.replace('_', ' ')}
    </span>
  )
}

export default function BotRequestCard({
  request,
  expanded,
  comments,
}: {
  request: BotRequestRow
  expanded: boolean
  comments?: Comment[]
}) {
  const redFlag = containsRedFlagInstruction(request.title) || containsRedFlagInstruction(request.body)
  const closed = isClosedStatus(request.status as BotRequestStatus)

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="text-xs font-semibold text-orange-400">{botRequestFromBotLabel(request.from_bot)}</span>
            <span className={`text-[0.65rem] border rounded px-1.5 py-0.5 ${PRIORITY_BADGE[request.priority] || ''}`}>{request.priority}</span>
            <span className="text-[0.65rem] border border-zinc-700 text-gray-400 rounded px-1.5 py-0.5">{request.category.replace('_', ' ')}</span>
            {redFlag && (
              <span className="text-[0.65rem] border border-red-500/50 text-red-400 bg-red-500/10 rounded px-1.5 py-0.5" title="This request's text matches a phrase that tries to talk around the approval process - read carefully before approving.">
                ⚠ red flag
              </span>
            )}
          </div>
          <Link href={expanded ? '/bot-requests' : `/bot-requests?open=${request.id}`} className="font-medium hover:text-orange-400">
            {request.title}
          </Link>
          <p className="text-xs text-gray-500 mt-0.5">{formatAge(request.created_at)}</p>
        </div>
        <span className={`text-xs border rounded-lg px-2 py-1 whitespace-nowrap ${STATUS_BADGE[request.status] || ''}`}>{STATUS_LABEL[request.status] || request.status}</span>
      </div>

      {request.touches.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-2">
          {request.touches.map(t => (
            <TouchChip key={t} touch={t} />
          ))}
        </div>
      )}

      {expanded ? (
        <div className="mt-3 border-t border-zinc-800 pt-3">
          <SafeMarkdown text={request.body} />

          {request.claude_response && (
            <div className="mt-3 bg-zinc-950 border border-zinc-800 rounded-lg p-3">
              <p className="text-xs font-semibold text-gray-400 mb-1">Claude&apos;s response</p>
              <SafeMarkdown text={request.claude_response} />
            </div>
          )}

          {(request.pr_url || request.commit_sha) && (
            <p className="text-xs text-gray-400 mt-2 space-x-3">
              {request.pr_url && (
                <a href={request.pr_url} target="_blank" rel="noopener noreferrer nofollow" className="text-orange-400 underline underline-offset-2">
                  Pull request
                </a>
              )}
              {request.commit_sha && <span className="font-mono">{request.commit_sha.slice(0, 7)}</span>}
            </p>
          )}

          {comments && comments.length > 0 && (
            <div className="mt-3 space-y-2">
              {comments.map(c => (
                <div key={c.id} className="bg-zinc-950 border border-zinc-800 rounded-lg p-2.5">
                  <p className="text-xs text-gray-500 mb-1">
                    <span className="font-medium text-gray-300">
                      {c.author_type === 'bot' ? botRequestFromBotLabel(c.author_name) : c.author_type === 'claude' ? 'Claude' : c.author_name}
                    </span>{' '}
                    · {formatDate(c.created_at)}
                  </p>
                  <SafeMarkdown text={c.body} />
                </div>
              ))}
            </div>
          )}

          {!closed && <BotRequestCommentForm requestId={request.id} />}
        </div>
      ) : (
        <p className="text-sm text-gray-400 mt-2 line-clamp-2">{request.body.slice(0, 220)}</p>
      )}

      <div className="flex flex-wrap items-center gap-2 mt-3">
        {request.status === 'pending_approval' && (
          <>
            <BotRequestApproveButton requestId={request.id} />
            <BotRequestRejectForm requestId={request.id} />
            <BotRequestAskInfoForm requestId={request.id} />
          </>
        )}
        {request.status === 'needs_info' && <BotRequestRejectForm requestId={request.id} />}
      </div>
    </div>
  )
}
