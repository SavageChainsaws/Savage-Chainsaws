'use client'

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { MERCH_CONTACT, MERCH_ITEMS, buildShirtRequestMessage, type MerchItem } from '@/lib/merch/catalog'
import { readMerchReturnPath } from '@/lib/merch/returnPath'
import SiteFooter from './SiteFooter'

function subscribeMerchReturnPath() {
  return () => {}
}

function getMerchReturnPathSnapshot() {
  return readMerchReturnPath()
}

function getMerchReturnPathServerSnapshot() {
  return null
}

export default function MerchPageClient() {
  const returnPath = useSyncExternalStore(
    subscribeMerchReturnPath,
    getMerchReturnPathSnapshot,
    getMerchReturnPathServerSnapshot
  )
  const [shirtNote, setShirtNote] = useState('')
  const [showShirtRequest, setShowShirtRequest] = useState(false)

  const shirtMessage = buildShirtRequestMessage(shirtNote)
  const smsHref = `sms:${MERCH_CONTACT.phoneTel}?&body=${encodeURIComponent(shirtMessage)}`
  const mailHref = `mailto:${MERCH_CONTACT.email}?subject=${encodeURIComponent('Savage Chainsaws shirt request')}&body=${encodeURIComponent(shirtMessage)}`

  return (
    <main className="min-h-screen bg-black text-white">
      <header className="sticky top-0 z-10 bg-black border-b border-zinc-800">
        <div className="max-w-5xl mx-auto p-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/images/logo.png" alt="Savage Chainsaws" className="h-9 w-9 object-contain" />
            <div className="min-w-0">
              <p className="text-sm font-semibold truncate">
                SAVAGE <span className="text-orange-500">CHAINSAWS</span>
              </p>
              <p className="text-xs text-gray-500 truncate">Shop merch</p>
            </div>
          </div>
          {returnPath && (
            <Link href={returnPath} className="shrink-0 text-sm text-gray-400 hover:text-white">
              ← Back to Supplies
            </Link>
          )}
        </div>
      </header>

      <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight">Merch</h1>
          <p className="text-sm text-gray-400 max-w-2xl">
            Official Savage Chainsaws gear. Shirts are available made to order — text or email for sizes and pricing.
            Hats and scrench holders are coming soon.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {MERCH_ITEMS.map((item) => (
            <MerchCard
              key={item.id}
              item={item}
              onRequest={item.orderable ? () => setShowShirtRequest(true) : undefined}
            />
          ))}
        </div>

        {showShirtRequest && (
          <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold">Request a shirt</h2>
              <p className="text-sm text-gray-400 mt-1">
                Made to order — sizes & pricing on request. Add a size, color, or quantity if you already know it.
              </p>
            </div>
            <textarea
              value={shirtNote}
              onChange={(e) => setShirtNote(e.target.value.slice(0, 500))}
              placeholder="Size, quantity, or anything else we should know (optional)"
              className="w-full bg-zinc-800 border border-zinc-700 rounded-lg px-3 py-2 text-sm min-h-[88px] focus:outline-none focus:border-orange-500"
            />
            <div className="flex flex-col sm:flex-row gap-2">
              <a
                href={smsHref}
                className="flex-1 text-center bg-orange-600 hover:bg-orange-500 text-white font-medium py-2.5 rounded-lg transition"
              >
                Text {MERCH_CONTACT.phoneDisplay}
              </a>
              <a
                href={mailHref}
                className="flex-1 text-center border border-zinc-600 hover:border-orange-500 text-white font-medium py-2.5 rounded-lg transition"
              >
                Email {MERCH_CONTACT.email}
              </a>
            </div>
          </section>
        )}

        <SiteFooter />
      </div>
    </main>
  )
}

function MerchCard({ item, onRequest }: { item: MerchItem; onRequest?: () => void }) {
  const available = item.status === 'available'

  return (
    <article className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden flex flex-col">
      <div className="aspect-square bg-black flex items-center justify-center p-8">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={item.imageSrc} alt={item.imageAlt} className="w-full h-full object-contain" />
      </div>
      <div className="p-4 flex-1 flex flex-col gap-3">
        <span
          className={`self-start text-[11px] font-semibold tracking-wide rounded-full px-2.5 py-1 border ${
            available
              ? 'bg-orange-500/15 text-orange-400 border-orange-500/40'
              : 'bg-zinc-800 text-gray-400 border-zinc-700'
          }`}
        >
          {item.statusLabel}
        </span>
        <h2 className="text-base font-semibold leading-snug">{item.name}</h2>
        <p className="text-sm text-gray-400 leading-relaxed">{item.description}</p>
        {item.priceLabel && <p className="text-sm text-orange-400">{item.priceLabel}</p>}
        {item.orderable ? (
          <button
            type="button"
            onClick={onRequest}
            className="mt-auto w-full bg-orange-600 hover:bg-orange-500 text-white font-medium py-2.5 rounded-lg transition"
          >
            {item.ctaLabel}
          </button>
        ) : (
          <button
            type="button"
            disabled
            className="mt-auto w-full border border-zinc-700 text-gray-500 font-medium py-2.5 rounded-lg cursor-not-allowed"
          >
            {item.ctaLabel}
          </button>
        )}
      </div>
    </article>
  )
}
