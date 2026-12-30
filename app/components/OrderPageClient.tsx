'use client'

import { useMemo, useRef, useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { submitOrderRequestAction, type OrderAccessInput } from '../actions/orderSubmit'
import { submitPublicCatalogRequestAction } from '../actions/publicCatalogSubmit'
import UpgradesCalloutBanner from './UpgradesCalloutBanner'
import MerchNavLink from './MerchNavLink'
import {
  ALL_SUBCATEGORY_ID,
  buildSubcategoryTabs,
  itemMatchesSubcategory,
  ROPE_CLIMBING_SLUG,
} from '@/lib/orderPage/ropeClimbingSubcategory'
import type { AdminOrderView, OrderPageCategory, OrderPageItem } from '@/lib/orderPage/orderPageTypes'
import { formatCostPrice, formatMargin } from '@/lib/orderPage/pricingDisplay'
import {
  formatCatalogItemPrice,
  formatOrderLineTotal,
  formatOrderSubtotal,
  isQuoteOnRequestPrice,
} from '@/lib/orderPage/pricing'
import { formatCatalogPrice } from '@/lib/orderPage/quotePrice'
import RopeClimbingFrame from './RopeClimbingFrame'

export type { OrderPageCategory, OrderPageItem }

export type OrderAccessContext = OrderAccessInput | { kind: 'admin' } | { kind: 'catalog' }

type PricingMode = 'cost-retail' | 'retail-only'

const CATALOG_GRID_CLASS =
  'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4 gap-2.5'

const CATEGORY_TAB_CLASS =
  'shrink-0 px-3 py-1.5 rounded-full text-sm font-bold border-2 transition'

export default function OrderPageClient({
  customerName,
  categories,
  access,
  upgradesHref,
  adminView,
  banner,
}: {
  customerName: string
  categories: OrderPageCategory[]
  access: OrderAccessContext
  upgradesHref?: string
  adminView?: AdminOrderView
  banner?: string
}) {
  const isPublicCatalog = access.kind === 'catalog'
  // Public /catalog never receives adminView, even for an admin session.
  const isAdminView = !!adminView && !isPublicCatalog
  const isReferenceOnly = access.kind === 'admin'
  const [activeCategory, setActiveCategory] = useState(categories[0]?.slug ?? '')
  const [activeSubcategory, setActiveSubcategory] = useState(ALL_SUBCATEGORY_ID)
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
  const [pricingMode, setPricingMode] = useState<PricingMode>(isAdminView ? 'cost-retail' : 'retail-only')
  const submissionIdRef = useRef<string>(crypto.randomUUID())

  const showInternalPricing = isAdminView && pricingMode === 'cost-retail'
  const allItems = useMemo(() => categories.flatMap((c) => c.items), [categories])
  const currentCategory = categories.find((c) => c.slug === activeCategory) ?? categories[0]
  const subcategoryTabs = useMemo(
    () => (currentCategory ? buildSubcategoryTabs(currentCategory.items, currentCategory.slug) : []),
    [currentCategory]
  )
  const visibleItems = useMemo(() => {
    if (!currentCategory) return []
    if (subcategoryTabs.length === 0) return currentCategory.items
    return currentCategory.items.filter((item) =>
      itemMatchesSubcategory(item, currentCategory.slug, activeSubcategory)
    )
  }, [currentCategory, subcategoryTabs.length, activeSubcategory])

  const selectCategory = useCallback((slug: string) => {
    setActiveCategory(slug)
    setActiveSubcategory(ALL_SUBCATEGORY_ID)
    setLightboxSku(null)
  }, [])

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
  const subtotalLabel = useMemo(() => formatOrderSubtotal(lines), [lines])
  const lineCount = lines.length

  async function handleSubmit() {
    if (access.kind === 'admin') return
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
          access,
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

  const adminChrome = isAdminView ? (
    <AdminPricingChrome
      mode={pricingMode}
      onModeChange={setPricingMode}
      customers={adminView.customers}
      selectedCustomerId={adminView.selectedCustomerId}
    />
  ) : null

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
        {adminChrome}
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
            <div key={l.sku} className="flex flex-col gap-3 bg-zinc-900 border border-zinc-800 rounded-lg p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-bold text-white leading-snug">{l.name}</p>
                {l.specs && <p className="text-xs font-medium text-zinc-200">{l.specs}</p>}
                {isQuoteOnRequestPrice(l.price) && (
                  <p className="text-xs font-semibold text-amber-200">{isPublicCatalog ? formatCatalogPrice(l.price, l.notes) : formatCatalogItemPrice(l.price, l.notes)}</p>
                )}
                {showInternalPricing && (
                  <p className="text-[11px] text-amber-400 mt-1">
                    Cost {formatCostPrice(adminView?.costsBySku[l.sku])} · Margin {formatMargin(l.price, adminView?.costsBySku[l.sku])}
                  </p>
                )}
              </div>
              <div className="flex items-center justify-between gap-3 sm:justify-end sm:shrink-0">
                <QtyStepper qty={l.qty} onChange={(q) => setQty(l.sku, q)} />
                <span className={`text-sm text-right ${isQuoteOnRequestPrice(l.price) ? 'max-w-[7.5rem] leading-snug text-amber-400' : 'w-20'}`}>
                  {formatOrderLineTotal(l.price, l.qty)}
                </span>
              </div>
            </div>
          ))}

          {lines.length > 0 && (
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-zinc-800 text-sm">
              <span className="text-gray-400">Estimated subtotal</span>
              <span className="font-semibold text-right">{subtotalLabel}</span>
            </div>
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
      {adminChrome}
      <header className={`${isAdminView ? '' : 'sticky top-0 z-10'} bg-black border-b border-zinc-800`}>
        <div className="p-4 flex items-center gap-3">
          <img src="/images/logo.png" alt="Savage Chainsaws" className="h-9 w-9 object-contain" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold truncate">Savage Chainsaws</p>
            <p className="text-xs text-gray-500 truncate">{customerName}</p>
          </div>
          {isAdminView && (
            <Link href="/" className="text-xs text-gray-400 hover:text-white border border-zinc-700 rounded-lg px-2.5 py-1.5 shrink-0">
              Dashboard
            </Link>
          )}
        </div>
        {banner && (
          <p className="px-4 pb-3 text-xs text-gray-400 leading-relaxed">{banner}</p>
        )}
        <nav className="flex gap-2 overflow-x-auto px-4 pb-3 no-scrollbar">
          {categories.map((c) => (
            <button
              key={c.slug}
              type="button"
              onClick={() => selectCategory(c.slug)}
              className={`${CATEGORY_TAB_CLASS} ${
                c.slug === ROPE_CLIMBING_SLUG
                  ? c.slug === activeCategory
                    ? 'rope-climbing-tab-active'
                    : 'rope-climbing-tab'
                  : c.slug === activeCategory
                    ? 'bg-orange-600 border-orange-300 text-white'
                    : 'border-zinc-400 bg-zinc-900 text-white hover:border-zinc-200'
              }`}
            >
              {c.name}
            </button>
          ))}
          <MerchNavLink className={`${CATEGORY_TAB_CLASS} border-orange-400 text-orange-200 hover:bg-orange-500/15`} />
        </nav>
        {subcategoryTabs.length > 0 && (
          <nav
            aria-label="Filter by equipment type"
            className="flex gap-2 overflow-x-auto sm:flex-wrap px-4 pb-3 no-scrollbar"
          >
            {subcategoryTabs.map((tab) => {
              const selected = tab.id === activeSubcategory
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    setActiveSubcategory(tab.id)
                    setLightboxSku(null)
                  }}
                  className={`shrink-0 min-h-9 px-3 py-2 rounded-full text-sm font-bold border-2 transition ${
                    selected
                      ? 'bg-[#f05100] border-orange-300 text-white'
                      : 'border-zinc-400 bg-zinc-900 text-white hover:border-zinc-200'
                  }`}
                >
                  {tab.label}
                  <span className={selected ? 'text-white' : 'text-zinc-200'}> {tab.count}</span>
                </button>
              )
            })}
          </nav>
        )}
      </header>

      {upgradesHref ? <UpgradesCalloutBanner href={upgradesHref} /> : null}

      <div className="p-4">
        {categories.length === 0 ? (
          <p className="text-center text-gray-500 py-16">No items available yet. Contact Savage Chainsaws.</p>
        ) : !currentCategory || currentCategory.items.length === 0 ? (
          <p className="text-center text-gray-500 py-16">No items yet in this category.</p>
        ) : currentCategory.slug === ROPE_CLIMBING_SLUG ? (
          <RopeClimbingFrame>
            <div>
              <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-[#eaff55]">
                {currentCategory.name}
              </p>
              {visibleItems.length === 0 ? (
                <p className="text-center text-gray-500 py-16">No items in this equipment type.</p>
              ) : (
                <div className={CATALOG_GRID_CLASS}>
                  {visibleItems.map((item) => (
                    <ItemCard
                      key={item.sku}
                      item={item}
                      qty={qtyBySku[item.sku] || 0}
                      onChangeQty={(q) => setQty(item.sku, q)}
                      onOpenImage={() => setLightboxSku(item.sku)}
                      cost={showInternalPricing ? adminView?.costsBySku[item.sku] : undefined}
                      showInternalPricing={showInternalPricing}
                      hideQty={isReferenceOnly}
                    />
                  ))}
                </div>
              )}
            </div>
          </RopeClimbingFrame>
        ) : visibleItems.length === 0 ? (
          <p className="text-center text-gray-500 py-16">No items in this equipment type.</p>
        ) : (
          <div className={CATALOG_GRID_CLASS}>
            {visibleItems.map((item) => (
              <ItemCard
                key={item.sku}
                item={item}
                qty={qtyBySku[item.sku] || 0}
                onChangeQty={(q) => setQty(item.sku, q)}
                onOpenImage={() => setLightboxSku(item.sku)}
                cost={showInternalPricing ? adminView?.costsBySku[item.sku] : undefined}
                showInternalPricing={showInternalPricing}
                hideQty={isReferenceOnly}
              />
            ))}
          </div>
        )}
      </div>

      {lineCount > 0 && !isReferenceOnly && (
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
          items={visibleItems}
          activeSku={lightboxSku}
          onChangeSku={setLightboxSku}
          onClose={() => setLightboxSku(null)}
          cost={showInternalPricing ? adminView?.costsBySku[lightboxSku] : undefined}
          showInternalPricing={showInternalPricing}
        />
      )}
    </main>
  )
}

function AdminPricingChrome({
  mode,
  onModeChange,
  customers,
  selectedCustomerId,
}: {
  mode: PricingMode
  onModeChange: (mode: PricingMode) => void
  customers: { id: string; name: string }[]
  selectedCustomerId: string | null
}) {
  const retailOnly = mode === 'retail-only'
  const router = useRouter()
  return (
    <div
      className={`sticky top-0 z-20 border-b px-3 py-2.5 ${
        retailOnly ? 'bg-emerald-950 border-emerald-700' : 'bg-amber-950 border-amber-600'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
        <div className="min-w-0 flex-1">
          <p className={`text-xs font-bold uppercase tracking-wider ${retailOnly ? 'text-emerald-300' : 'text-amber-300'}`}>
            {retailOnly ? 'Retail-only · safe to show a customer' : 'Internal · Cost & Retail visible'}
          </p>
          <p className="text-[11px] text-gray-300 mt-0.5">
            {retailOnly
              ? 'Costs, dealer pricing, and margins are hidden.'
              : 'Flip to Retail-only before handing over your screen.'}
            {!retailOnly && (
              <>
                {' '}
                <Link href="/cost-match" className="underline text-amber-200 hover:text-white">
                  Match missing costs
                </Link>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {customers.length > 1 && selectedCustomerId && (
            <form>
              <select
                name="customer"
                defaultValue={selectedCustomerId}
                onChange={(e) => {
                  router.push(`/order?customer=${encodeURIComponent(e.target.value)}`)
                }}
                className="bg-black/40 border border-zinc-600 text-white text-xs rounded-lg px-2 py-2 max-w-[10rem]"
                aria-label="Customer catalog"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </form>
          )}
          <button
            type="button"
            onClick={() => onModeChange(retailOnly ? 'cost-retail' : 'retail-only')}
            className={`min-h-11 px-4 py-2 rounded-lg text-sm font-semibold transition ${
              retailOnly
                ? 'bg-emerald-500 hover:bg-emerald-400 text-black'
                : 'bg-[#f05100] hover:bg-orange-500 text-white'
            }`}
            aria-pressed={retailOnly}
          >
            {retailOnly ? 'Show Cost & Retail' : 'Retail-only'}
          </button>
        </div>
      </div>
    </div>
  )
}

function ItemCard({
  item,
  qty,
  onChangeQty,
  onOpenImage,
  cost,
  showInternalPricing,
  hideQty,
}: {
  item: OrderPageItem
  qty: number
  onChangeQty: (qty: number) => void
  onOpenImage: () => void
  cost?: number
  showInternalPricing: boolean
  hideQty: boolean
}) {
  const quoteOnRequest = isQuoteOnRequestPrice(item.price)
  const retailLabel = formatCatalogItemPrice(item.price, item.notes)
  return (
    <div className="bg-zinc-900 border border-zinc-700 rounded-lg overflow-hidden flex flex-col">
      <button onClick={onOpenImage} className="aspect-[4/3] bg-zinc-800 flex items-center justify-center p-1.5" aria-label={`View photo of ${item.name}`}>
        {item.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.imageUrl} alt={item.name} className="w-full h-full object-contain" />
        ) : (
          <span className="text-zinc-300 text-xs font-medium">No photo</span>
        )}
      </button>
      <div className="p-2 flex-1 flex flex-col gap-1">
        <p className="text-sm font-bold text-white leading-snug line-clamp-2">{item.name}</p>
        {item.specs && <p className="text-xs font-medium text-zinc-200 line-clamp-2">{item.specs}</p>}
        {item.notes && !quoteOnRequest && (
          <p className="text-xs font-medium text-amber-200 line-clamp-2">{item.notes}</p>
        )}
        {showInternalPricing ? (
          <div className="mt-auto space-y-0.5 text-xs">
            <p className="font-medium text-amber-200">Cost {formatCostPrice(cost)}</p>
            <p className={`font-bold text-white ${quoteOnRequest ? 'text-xs leading-snug' : 'text-sm'}`}>Retail {retailLabel}</p>
            <p className="font-medium text-zinc-200">Margin {formatMargin(item.price, cost)}</p>
          </div>
        ) : (
          <p className={`mt-auto ${quoteOnRequest ? 'text-xs font-semibold text-amber-200 leading-snug' : 'text-sm font-bold text-white'}`}>
            {retailLabel}
          </p>
        )}
        {!hideQty && <QtyStepper qty={qty} onChange={onChangeQty} compact />}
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
  cost,
  showInternalPricing,
}: {
  items: OrderPageItem[]
  activeSku: string
  onChangeSku: (sku: string) => void
  onClose: () => void
  cost?: number
  showInternalPricing: boolean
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

  const quoteOnRequest = isQuoteOnRequestPrice(item.price)
  const retailLabel = formatCatalogItemPrice(item.price, item.notes)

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
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg aspect-[4/3] max-h-[60vh] mx-auto w-full flex items-center justify-center p-3">
          {item.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.imageUrl} alt={item.name} className="w-full h-full object-contain" />
          ) : (
            <span className="text-gray-600">No photo</span>
          )}
        </div>
        <p className="text-white font-bold">{item.name}</p>
        {item.specs && <p className="text-zinc-200 text-sm font-medium">{item.specs}</p>}
        {showInternalPricing ? (
          <div className="space-y-1">
            <p className="text-amber-300 text-sm">Cost {formatCostPrice(cost)}</p>
            <p className={quoteOnRequest ? 'text-amber-400 text-sm' : 'text-white font-semibold'}>Retail {retailLabel}</p>
            <p className="text-gray-400 text-sm">Margin {formatMargin(item.price, cost)}</p>
          </div>
        ) : (
          <p className={quoteOnRequest ? 'text-amber-400 text-sm' : 'text-white font-semibold'}>{retailLabel}</p>
        )}
      </div>
    </div>
  )
}
