'use client'

import { useMemo, useRef, useState, useEffect, useCallback } from 'react'
import { submitOrderRequestAction, type OrderAccessInput } from '../actions/orderSubmit'
import { submitPublicCatalogRequestAction } from '../actions/publicCatalogSubmit'
import { formatCatalogPrice, isQuoteOnRequestPrice, pricedLineTotal } from '@/lib/orderPage/quotePrice'

export type OrderPageItem = {
  sku: string
  name: string
  subcategory: string | null
  specs: string | null
  notes: string | null
  price: number
  imageUrl: string | null
}

export type OrderPageCategory = {
  slug: string
  name: string
  items: OrderPageItem[]
}

export type OrderAccessContext = OrderAccessInput | { kind: 'catalog' }

export default function OrderPageClient({
  customerName,
  categories,
  access,
  banner,
}: {
  customerName: string
  categories: OrderPageCategory[]
  access: OrderAccessContext
  banner?: string
}) {
  const isPublicCatalog = access.kind === 'catalog'
  const [activeCategory, setActiveCategory] = useState(categories[0]?.slug ?? '')
  const [qtyBySku, setQtyBySku] = useState<Record<string, number>>({})
  const [lightboxSku, setLightboxSku] = useState<string | null>(null)
  const [view, setView] = useState<'browse' | 'review' | 'done'>('browse')
  const [notes, setNotes] = useState('')
  const [contactName, setContactName] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [requestNumber, setRequestNumber] = useState<string | null>(null)
  const submissionIdRef = useRef<string>(crypto.randomUUID())

  const allItems = useMemo(() => categories.flatMap((c) => c.items), [categories])
  const currentCategory = categories.find((c) => c.slug === activeCategory) ?? categories[0]

  const setQty = useCallback((sku: string, qty: number) => {
    setQtyBySku((prev) => ({ ...prev, [sku]: Math.max(0, Math.min(999, qty)) }))
  }, [])

  const lines = useMemo(
    () =>
      allItems
        .filter((i) => (qtyBySku[i.sku] || 0) > 0)
        .map((i) => ({ ...i, qty: qtyBySku[i.sku] })),
    [allItems, qtyBySku]
  )
  const subtotal = useMemo(() => lines.reduce((sum, l) => sum + pricedLineTotal(l.price, l.qty), 0), [lines])
  const lineCount = lines.length
  const hasQuoteLines = lines.some((l) => isQuoteOnRequestPrice(l.price))

  async function handleSubmit() {
    if (isPublicCatalog) {
      if (!contactName.trim()) {
        setSubmitError('Please enter your name.')
        return
      }
      if (!contactPhone.trim()) {
        setSubmitError('Please enter your phone number.')
        return
      }
      if (!contactEmail.trim()) {
        setSubmitError('Please enter a valid email address.')
        return
      }
    }
    setSubmitting(true)
    setSubmitError('')
    const honeypot = (document.getElementById('order-honeypot') as HTMLInputElement | null)?.value || ''
    const payloadLines = lines.map((l) => ({ sku: l.sku, qty: l.qty }))
    const result = isPublicCatalog
      ? await submitPublicCatalogRequestAction({
          submissionId: submissionIdRef.current,
          lines: payloadLines,
          notes,
          name: contactName,
          phone: contactPhone,
          email: contactEmail,
          honeypot,
        })
      : await submitOrderRequestAction({
          access: access as Exclude<OrderAccessContext, { kind: 'catalog' }>,
          submissionId: submissionIdRef.current,
          lines: payloadLines,
          notes,
          honeypot,
        })
    setSubmitting(false)
    if (!result.ok) {
      setSubmitError(result.error)
      return
    }
    setRequestNumber(result.requestNumber)
    setView('done')
  }

  if (view === 'done') {
    return (
      <main className="min-h-screen bg-black text-white flex items-center justify-center p-4">
        <div className="max-w-md text-center space-y-4">
          <img src="/images/logo.png" alt="Savage Chainsaws" className="h-14 w-14 mx-auto object-contain" />
          <h1 className="text-xl font-bold">{isPublicCatalog ? 'Request received' : 'Order request received'}</h1>
          <p className="text-gray-400">
            {requestNumber ? `Reference ${requestNumber}. ` : ''}
            Savage Chainsaws will review this {isPublicCatalog ? 'request' : 'order'} and follow up with you directly.
          </p>
        </div>
      </main>
    )
  }

  if (view === 'review') {
    return (
      <main className="min-h-screen bg-black text-white pb-28">
        <header className="sticky top-0 bg-black border-b border-zinc-800 p-4 flex items-center justify-between">
          <button onClick={() => setView('browse')} className="text-sm text-gray-400 hover:text-white">
            ← Back
          </button>
          <h1 className="text-sm font-semibold">{isPublicCatalog ? 'Review request' : 'Review order'}</h1>
          <span />
        </header>

        <div className="p-4 space-y-3">
          {lines.length === 0 && <p className="text-gray-500 text-sm">No items selected yet.</p>}
          {lines.map((l) => (
            <div key={l.sku} className="flex items-center justify-between bg-zinc-900 border border-zinc-800 rounded-lg p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{l.name}</p>
                {l.specs && <p className="text-xs text-gray-500 truncate">{l.specs}</p>}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <QtyStepper qty={l.qty} onChange={(q) => setQty(l.sku, q)} />
                <span className="text-sm w-28 text-right">
                  {isQuoteOnRequestPrice(l.price) ? formatCatalogPrice(l.price, l.notes) : `$${(l.price * l.qty).toFixed(2)}`}
                </span>
              </div>
            </div>
          ))}

          {lines.length > 0 && (
            <div className="flex items-center justify-between pt-2 border-t border-zinc-800 text-sm">
              <span className="text-gray-400">Estimated subtotal</span>
              <span className="font-semibold">${subtotal.toFixed(2)}</span>
            </div>
          )}
          {hasQuoteLines && (
            <p className="text-xs text-amber-500/80">Quote-on-request items are listed for follow-up and are not included in the subtotal.</p>
          )}

          {isPublicCatalog && (
            <div className="space-y-3 pt-2">
              <div>
                <label className="block text-xs text-gray-500 uppercase tracking-wider mb-1.5">Name</label>
                <input
                  type="text"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value.slice(0, 200))}
                  required
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm"
                  placeholder="Your name"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 uppercase tracking-wider mb-1.5">Phone</label>
                <input
                  type="tel"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value.slice(0, 40))}
                  required
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm"
                  placeholder="Phone number"
                />
              </div>
              <div>
                <label className="block text-xs text-gray-500 uppercase tracking-wider mb-1.5">Email</label>
                <input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value.slice(0, 320))}
                  required
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm"
                  placeholder="you@email.com"
                />
              </div>
            </div>
          )}

          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value.slice(0, 2000))}
            placeholder="Notes for Savage Chainsaws (optional)"
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm min-h-[80px]"
          />

          {/* Honeypot - hidden from real visitors via CSS, never via display:none (which some bots skip), left unlabeled so autofill doesn't fill it. */}
          <input
            id="order-honeypot"
            name="company"
            tabIndex={-1}
            autoComplete="off"
            className="absolute -left-[9999px] w-px h-px opacity-0"
            aria-hidden="true"
          />

          {submitError && (
            <p className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{submitError}</p>
          )}
        </div>

        <div className="fixed bottom-0 left-0 right-0 bg-black border-t border-zinc-800 p-4">
          <button
            onClick={handleSubmit}
            disabled={submitting || lines.length === 0}
            className="w-full bg-orange-600 hover:bg-orange-500 disabled:opacity-50 text-white font-medium py-3 rounded-lg transition"
          >
            {submitting ? 'Submitting...' : isPublicCatalog ? 'Submit parts request' : 'Submit order request'}
          </button>
        </div>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-black text-white pb-24">
      <header className="sticky top-0 z-10 bg-black border-b border-zinc-800">
        <div className="p-4 flex items-center gap-3">
          <img src="/images/logo.png" alt="Savage Chainsaws" className="h-9 w-9 object-contain" />
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate">Savage Chainsaws</p>
            <p className="text-xs text-gray-500 truncate">{customerName}</p>
          </div>
        </div>
        {banner && (
          <p className="px-4 pb-3 text-xs text-gray-400 leading-relaxed">{banner}</p>
        )}
        {categories.length > 0 && (
          <nav className="flex gap-2 overflow-x-auto px-4 pb-3 no-scrollbar">
            {categories.map((c) => (
              <button
                key={c.slug}
                onClick={() => setActiveCategory(c.slug)}
                className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium border transition ${
                  c.slug === activeCategory ? 'bg-orange-600 border-orange-600 text-white' : 'border-zinc-700 text-gray-300'
                }`}
              >
                {c.name}
              </button>
            ))}
          </nav>
        )}
      </header>

      <div className="p-4">
        {categories.length === 0 ? (
          <p className="text-center text-gray-500 py-16">No items available yet. Contact Savage Chainsaws.</p>
        ) : !currentCategory || currentCategory.items.length === 0 ? (
          <p className="text-center text-gray-500 py-16">No items yet in this category.</p>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {currentCategory.items.map((item) => (
              <ItemCard
                key={item.sku}
                item={item}
                qty={qtyBySku[item.sku] || 0}
                onChangeQty={(q) => setQty(item.sku, q)}
                onOpenImage={() => setLightboxSku(item.sku)}
              />
            ))}
          </div>
        )}
      </div>

      {lineCount > 0 && (
        <div className="fixed bottom-0 left-0 right-0 bg-black border-t border-zinc-800 p-4">
          <button
            onClick={() => setView('review')}
            className="w-full bg-orange-600 hover:bg-orange-500 text-white font-medium py-3 rounded-lg transition flex items-center justify-center gap-2"
          >
            {isPublicCatalog ? 'Review request' : 'Review order'} ({lineCount} {lineCount === 1 ? 'item' : 'items'})
          </button>
        </div>
      )}

      {lightboxSku && (
        <Lightbox
          items={currentCategory?.items ?? []}
          activeSku={lightboxSku}
          onChangeSku={setLightboxSku}
          onClose={() => setLightboxSku(null)}
        />
      )}
    </main>
  )
}

function ItemCard({
  item,
  qty,
  onChangeQty,
  onOpenImage,
}: {
  item: OrderPageItem
  qty: number
  onChangeQty: (qty: number) => void
  onOpenImage: () => void
}) {
  const quote = isQuoteOnRequestPrice(item.price)
  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-lg overflow-hidden flex flex-col">
      <button onClick={onOpenImage} className="aspect-square bg-zinc-800 flex items-center justify-center" aria-label={`View photo of ${item.name}`}>
        {item.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.imageUrl} alt={item.name} className="w-full h-full object-contain" />
        ) : (
          <span className="text-gray-600 text-xs">No photo</span>
        )}
      </button>
      <div className="p-2.5 flex-1 flex flex-col gap-1.5">
        <p className="text-xs font-medium leading-snug line-clamp-2">{item.name}</p>
        {item.specs && <p className="text-[11px] text-gray-500 line-clamp-1">{item.specs}</p>}
        {item.notes && !quote && <p className="text-[11px] text-amber-500/80 line-clamp-2">{item.notes}</p>}
        <p className={`text-sm font-semibold mt-auto ${quote ? 'text-amber-500/90 text-xs font-medium' : ''}`}>
          {formatCatalogPrice(item.price, item.notes)}
        </p>
        <QtyStepper qty={qty} onChange={onChangeQty} compact />
      </div>
    </div>
  )
}

function QtyStepper({ qty, onChange, compact }: { qty: number; onChange: (qty: number) => void; compact?: boolean }) {
  return (
    <div className={`flex items-center ${compact ? 'justify-between' : ''} gap-1`}>
      <button
        onClick={() => onChange(qty - 1)}
        disabled={qty <= 0}
        className="w-8 h-8 shrink-0 rounded-md border border-zinc-700 disabled:opacity-30 flex items-center justify-center"
        aria-label="Decrease quantity"
      >
        −
      </button>
      <span className="w-6 text-center text-sm">{qty}</span>
      <button
        onClick={() => onChange(qty + 1)}
        className="w-8 h-8 shrink-0 rounded-md border border-zinc-700 flex items-center justify-center"
        aria-label="Increase quantity"
      >
        +
      </button>
    </div>
  )
}

function Lightbox({
  items,
  activeSku,
  onChangeSku,
  onClose,
}: {
  items: OrderPageItem[]
  activeSku: string
  onChangeSku: (sku: string) => void
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const touchStartX = useRef<number | null>(null)
  const index = items.findIndex((i) => i.sku === activeSku)
  const item = items[index]

  useEffect(() => {
    closeRef.current?.focus()
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' && index < items.length - 1) onChangeSku(items[index + 1].sku)
      else if (e.key === 'ArrowLeft' && index > 0) onChangeSku(items[index - 1].sku)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [index, items, onChangeSku, onClose])

  if (!item) return null

  return (
    <div
      className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-4"
      onTouchStart={(e) => { touchStartX.current = e.touches[0].clientX }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null) return
        const delta = e.changedTouches[0].clientX - touchStartX.current
        if (delta > 50 && index > 0) onChangeSku(items[index - 1].sku)
        else if (delta < -50 && index < items.length - 1) onChangeSku(items[index + 1].sku)
        touchStartX.current = null
      }}
    >
      <button ref={closeRef} onClick={onClose} className="absolute top-4 right-4 text-white text-sm border border-zinc-700 rounded-lg px-3 py-1.5">
        Close
      </button>
      <div className="max-w-lg w-full text-center space-y-3">
        {item.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.imageUrl} alt={item.name} className="w-full max-h-[60vh] object-contain" />
        ) : (
          <div className="aspect-square bg-zinc-900 flex items-center justify-center text-gray-600">No photo</div>
        )}
        <p className="text-white font-medium">{item.name}</p>
        {item.specs && <p className="text-gray-400 text-sm">{item.specs}</p>}
        <p className="text-white font-semibold">{formatCatalogPrice(item.price, item.notes)}</p>
      </div>
    </div>
  )
}
