'use client'

import { useActionState, useEffect, useState } from 'react'
import useLockBodyScroll from './useLockBodyScroll'
import {
  createOrderLinkAction,
  revokeOrderLinkAction,
  restoreOrderLinkAction,
  updateOrderLinkLabelAction,
  updateCustomerOrderSlugAction,
} from '../actions/orderLinks'

export type OrderLinkRow = {
  id: string
  label: string
  code: string
  created_at: string
  last_used_at: string | null
  revoked_at: string | null
}

function buildUrl(slug: string, code: string): string {
  if (typeof window === 'undefined') return ''
  return `${window.location.origin}/order/${slug}-${code}`
}

export default function OrderLinksPanel({
  customerId,
  customerName,
  orderSlug,
  links,
}: {
  customerId: string
  customerName: string
  orderSlug: string | null
  links: OrderLinkRow[]
}) {
  const [isOpen, setIsOpen] = useState(false)
  useLockBodyScroll(isOpen)

  const [slugState, slugAction, slugPending] = useActionState(updateCustomerOrderSlugAction, null)
  const [slugInput, setSlugInput] = useState(orderSlug || '')
  const effectiveSlug = slugInput || 'your-slug'

  const [createState, createAction, createPending] = useActionState(createOrderLinkAction, null)
  const [newLabel, setNewLabel] = useState('')

  // Clears the label field once creation succeeds - adjusted during render
  // (React's documented "previous value in state" pattern) rather than in
  // a useEffect, to avoid the extra render pass a post-commit effect would
  // cause for what's really a render-time derivation.
  const [prevCreateState, setPrevCreateState] = useState(createState)
  if (createState !== prevCreateState) {
    setPrevCreateState(createState)
    if (createState?.success) setNewLabel('')
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="text-xs border border-zinc-700 hover:border-orange-500 hover:bg-zinc-800 text-gray-300 px-3 py-1.5 rounded-lg transition whitespace-nowrap"
      >
        Order links{links.filter((l) => !l.revoked_at).length > 0 ? ` (${links.filter((l) => !l.revoked_at).length})` : ''}
      </button>

      {isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-4 overflow-y-auto"
          onClick={() => setIsOpen(false)}
        >
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 max-w-lg w-full shadow-2xl my-8" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between mb-4">
              <h3 className="text-lg font-semibold text-orange-400">Order links - {customerName}</h3>
              <button type="button" onClick={() => setIsOpen(false)} aria-label="Close" className="text-gray-500 hover:text-white text-xl leading-none px-1">
                ×
              </button>
            </div>

            <div className="mb-5 pb-4 border-b border-zinc-800">
              <label className="block text-xs text-gray-500 mb-1">Order slug (cosmetic only - the link code is what grants access)</label>
              <form action={slugAction} className="flex gap-2">
                <input type="hidden" name="customer_id" value={customerId} />
                <input
                  name="order_slug"
                  value={slugInput}
                  onChange={(e) => setSlugInput(e.target.value.toLowerCase())}
                  placeholder="deangelos"
                  className="flex-1 min-w-0 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500"
                />
                <button type="submit" disabled={slugPending} className="shrink-0 text-sm border border-zinc-700 hover:bg-zinc-800 px-3 py-2 rounded-lg disabled:opacity-50">
                  Save
                </button>
              </form>
              {slugState && <p className={`text-xs mt-1 ${slugState.success ? 'text-green-400' : 'text-red-400'}`}>{slugState.message}</p>}
              <p className="text-xs text-gray-600 mt-1 break-all">Preview: .../order/{effectiveSlug}-&lt;code&gt;</p>
            </div>

            <div className="space-y-3 mb-5">
              {links.length === 0 && <p className="text-sm text-gray-500">No links yet.</p>}
              {links.map((link) => (
                <OrderLinkRow key={link.id} link={link} slug={slugInput || 'order'} />
              ))}
            </div>

            <form action={createAction} className="flex gap-2 border-t border-zinc-800 pt-4">
              <input type="hidden" name="customer_id" value={customerId} />
              <input
                name="label"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Label (e.g. fleet buyer Mike)"
                required
                className="flex-1 min-w-0 bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-orange-500"
              />
              <button
                type="submit"
                disabled={createPending}
                className="shrink-0 bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white text-sm font-medium px-4 py-2 rounded-lg"
              >
                {createPending ? 'Creating...' : 'New link'}
              </button>
            </form>
            {createState && !createState.success && <p className="text-xs text-red-400 mt-2">{createState.message}</p>}
          </div>
        </div>
      )}
    </>
  )
}

function OrderLinkRow({ link, slug }: { link: OrderLinkRow; slug: string }) {
  const [url, setUrl] = useState('')
  const [copied, setCopied] = useState(false)
  const [editingLabel, setEditingLabel] = useState(false)
  const [labelState, labelAction] = useActionState(updateOrderLinkLabelAction, null)
  const [revokeState, revokeAction, revokePending] = useActionState(revokeOrderLinkAction, null)
  const [restoreState, restoreAction, restorePending] = useActionState(restoreOrderLinkAction, null)

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(buildUrl(slug, link.code))
  }, [slug, link.code])

  const [prevLabelState, setPrevLabelState] = useState(labelState)
  if (labelState !== prevLabelState) {
    setPrevLabelState(labelState)
    if (labelState?.success) setEditingLabel(false)
  }

  async function copy() {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  const textHref = `sms:?&body=${encodeURIComponent(`Here's the Savage Chainsaws order page: ${url}`)}`
  const revoked = !!link.revoked_at

  return (
    <div className={`border rounded-lg p-3 ${revoked ? 'border-zinc-800 opacity-60' : 'border-zinc-700'}`}>
      <div className="flex items-start justify-between gap-2">
        {editingLabel ? (
          <form action={labelAction} className="flex-1 flex gap-1">
            <input type="hidden" name="id" value={link.id} />
            <input
              name="label"
              defaultValue={link.label}
              autoFocus
              className="flex-1 min-w-0 bg-zinc-800 border border-zinc-700 rounded px-2 py-1 text-sm"
            />
            <button type="submit" className="text-xs text-orange-400">
              Save
            </button>
          </form>
        ) : (
          <button type="button" onClick={() => setEditingLabel(true)} className="text-sm font-medium text-left hover:text-orange-400">
            {link.label}
          </button>
        )}
        {revoked ? <span className="text-xs text-gray-500 shrink-0">Revoked</span> : <span className="text-xs text-green-500 shrink-0">Active</span>}
      </div>
      <code className="block text-xs text-gray-500 truncate mt-1">{url}</code>
      <p className="text-xs text-gray-600 mt-0.5">
        {link.last_used_at ? `Last used ${new Date(link.last_used_at).toLocaleDateString()}` : 'Never used'}
      </p>

      {!revoked && (
        <div className="flex gap-2 mt-2 flex-wrap">
          <button type="button" onClick={copy} className="text-xs bg-orange-600 hover:bg-orange-500 text-white font-medium px-2.5 py-1.5 rounded-lg">
            {copied ? 'Copied!' : 'Copy link'}
          </button>
          <a href={textHref} className="text-xs border border-zinc-700 hover:bg-zinc-800 px-2.5 py-1.5 rounded-lg">
            Text link
          </a>
          <form action={revokeAction}>
            <input type="hidden" name="id" value={link.id} />
            <button type="submit" disabled={revokePending} className="text-xs border border-red-900 text-red-400 hover:bg-red-950/40 px-2.5 py-1.5 rounded-lg disabled:opacity-50">
              Revoke
            </button>
          </form>
        </div>
      )}
      {revoked && (
        <form action={restoreAction} className="mt-2">
          <input type="hidden" name="id" value={link.id} />
          <button type="submit" disabled={restorePending} className="text-xs border border-zinc-700 hover:bg-zinc-800 px-2.5 py-1.5 rounded-lg disabled:opacity-50">
            Restore
          </button>
        </form>
      )}
      {revokeState && !revokeState.success && <p className="text-xs text-red-400 mt-1">{revokeState.message}</p>}
      {restoreState && !restoreState.success && <p className="text-xs text-red-400 mt-1">{restoreState.message}</p>}
    </div>
  )
}
