import { getSessionInfo } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import CopyPublicRetailLink from '../components/CopyPublicRetailLink'
import BotRequestCard, { type BotRequestRow } from '../components/BotRequestCard'
import { CATEGORY_VALUES, PRIORITY_VALUES, STATUS_VALUES, FROM_BOT_VALUES, botRequestFromBotLabel } from '@/lib/bot/requestRules'
import { formatEasternTime } from '@/lib/dates'
import { isQuoteOnRequestPrice } from '@/lib/orderPage/pricing'

type SearchParams = { status?: string; bot?: string; category?: string; priority?: string; open?: string; tab?: string }

const REQUEST_COLUMNS =
  'id, created_at, updated_at, from_bot, title, body, category, priority, touches, status, claude_response, pr_url, commit_sha, links'

// Admin-only inbox for requests Stem/App Bot/Unit Bot/Financial Bot post
// to Claude (docs/bot-api.md "Bot Request Inbox") - replaces Jesse
// relaying every message by hand. Approve/Reject/Ask-for-info are one-tap
// server actions on each card (app/actions/botRequests.ts); Claude picks
// up an approved request through its own separate mechanism, never
// through this page.
export default async function BotRequestsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { supabase, user, isAdmin } = await getSessionInfo()
  if (!user || !isAdmin) redirect('/login')

  const params = await searchParams
  const activeTab = params.tab === 'orders' ? 'orders' : 'requests'

  // UI-level merge only (spec 7.1) - a second, completely separate query
  // against order_requests, never a join/view/union with bot_requests.
  // Nothing here ever reads bot_requests from an order, or vice versa.
  let orderRows: {
    id: string
    request_number: string
    submitted_at: string
    status: string
    flagged: boolean
    est_total: number
    link_label: string | null
    submitter_name: string | null
    customers: { name: string } | { name: string }[] | null
  }[] = []
  if (activeTab === 'orders') {
    const { data } = await supabase
      .from('order_requests')
      .select('id, request_number, submitted_at, status, flagged, est_total, link_label, submitter_name, customers(name)')
      .order('flagged', { ascending: false })
      .order('submitted_at', { ascending: false })
      .limit(200)
    orderRows = data || []
  }

  let query = supabase.from('bot_requests').select(REQUEST_COLUMNS).order('created_at', { ascending: false }).limit(200)
  if (params.status) query = query.eq('status', params.status)
  if (params.bot) query = query.eq('from_bot', params.bot)
  if (params.category) query = query.eq('category', params.category)
  if (params.priority) query = query.eq('priority', params.priority)

  const { data: requests } = await query
  const rows = (requests || []) as unknown as BotRequestRow[]

  // Urgent/high first, then oldest-first within a priority - same intent
  // as claude_list_approved_bot_requests()'s own ordering, applied here
  // across every status, not just 'approved'.
  const priorityRank: Record<string, number> = { urgent: 0, high: 1, normal: 2, low: 3 }
  rows.sort((a, b) => {
    const diff = (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2)
    if (diff !== 0) return diff
    return new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  })

  let openComments: { id: string; created_at: string; author_type: 'bot' | 'claude' | 'jess'; author_name: string; body: string }[] | undefined
  if (params.open) {
    const { data } = await supabase
      .from('bot_request_comments')
      .select('id, created_at, author_type, author_name, body')
      .eq('request_id', params.open)
      .order('created_at', { ascending: true })
    openComments = data || []
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-white p-4 sm:p-8 max-w-3xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-xl font-semibold">Bot Request Inbox</h1>
        <Link href="/" className="text-sm text-gray-400 hover:text-white">
          &larr; Dashboard
        </Link>
      </div>

      <p className="text-sm text-gray-500 mb-4">
        Requests Stem, App Bot, Unit Bot, and Financial Bot post for Claude to act on. Approve to let Claude start - the touches
        chips on each card are exactly what that approval covers.
      </p>

      <div className="flex gap-2 mb-5 items-center flex-wrap">
        <Link
          href="/bot-requests"
          className={`text-sm px-3 py-1.5 rounded-lg border ${activeTab === 'requests' ? 'bg-orange-600 border-orange-600 text-white' : 'border-zinc-700 text-gray-300'}`}
        >
          Bot Requests
        </Link>
        <Link
          href="/bot-requests?tab=orders"
          className={`text-sm px-3 py-1.5 rounded-lg border ${activeTab === 'orders' ? 'bg-orange-600 border-orange-600 text-white' : 'border-zinc-700 text-gray-300'}`}
        >
          Orders
        </Link>
        <CopyPublicRetailLink />
      </div>

      {activeTab === 'orders' ? (
        <div className="space-y-2">
          {orderRows.length === 0 && <p className="text-sm text-gray-500">No order requests yet.</p>}
          {orderRows.map((o) => {
            const customer = Array.isArray(o.customers) ? o.customers[0] : o.customers
            const submittedBy = o.link_label || o.submitter_name || 'Customer'
            const customerLabel = customer?.name || o.submitter_name || 'Public catalog'
            return (
              <Link
                key={o.id}
                href={`/order-requests/${o.id}`}
                className={`block border rounded-lg p-3 hover:border-orange-500/60 transition ${o.flagged ? 'border-amber-500/50 bg-amber-500/5' : 'border-zinc-800 bg-zinc-900'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">
                    {o.request_number} - {customerLabel}
                    {o.flagged && <span className="ml-2 text-xs text-amber-400">Double-check</span>}
                  </p>
                  <span className="text-xs text-gray-500 shrink-0">{o.status}</span>
                </div>
                <p className="text-xs text-gray-500 mt-0.5">
                  {submittedBy} &middot; {formatEasternTime(o.submitted_at)} &middot; {isQuoteOnRequestPrice(Number(o.est_total)) ? 'Quoted on request' : `$${Number(o.est_total).toFixed(2)}`}
                </p>
              </Link>
            )
          })}
        </div>
      ) : (
        <>
          <form method="get" className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-6">
        <select name="status" defaultValue={params.status || ''} className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs">
          <option value="">All statuses</option>
          {STATUS_VALUES.map(s => (
            <option key={s} value={s}>
              {s.replace('_', ' ')}
            </option>
          ))}
        </select>
        <select name="bot" defaultValue={params.bot || ''} className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs">
          <option value="">All bots</option>
          {FROM_BOT_VALUES.map(b => (
            <option key={b} value={b}>
              {botRequestFromBotLabel(b)}
            </option>
          ))}
        </select>
        <select name="category" defaultValue={params.category || ''} className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs">
          <option value="">All categories</option>
          {CATEGORY_VALUES.map(c => (
            <option key={c} value={c}>
              {c.replace('_', ' ')}
            </option>
          ))}
        </select>
        <select name="priority" defaultValue={params.priority || ''} className="bg-zinc-800 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs">
          <option value="">All priorities</option>
          {PRIORITY_VALUES.map(p => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <button type="submit" className="col-span-2 sm:col-span-4 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs">
          Filter
        </button>
      </form>

          <div className="space-y-3">
            {rows.length === 0 && <p className="text-sm text-gray-500">No requests match these filters.</p>}
            {rows.map(r => (
              <BotRequestCard key={r.id} request={r} expanded={params.open === r.id} comments={params.open === r.id ? openComments : undefined} />
            ))}
          </div>
        </>
      )}
    </div>
  )
}
