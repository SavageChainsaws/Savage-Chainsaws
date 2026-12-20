'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import useLockBodyScroll from './useLockBodyScroll'
import UpgradeBannerPhotos from './UpgradeBannerPhotos'
import {
  QUOTE_ON_REQUEST_DISCLAIMER,
  UPGRADE_CATEGORY_ORDER,
  upgradeAvailabilityLabel,
  upgradeCartKey,
  type CustomerUpgradeCatalog,
  type CustomerUpgradeItem,
} from '@/lib/orderPage/chainsawUpgradesShared'

export default function ChainsawUpgradesSection({
  catalog,
  qtyByKey,
  onChangeQty,
}: {
  catalog: CustomerUpgradeCatalog
  qtyByKey: Record<string, number>
  onChangeQty: (key: string, qty: number, item: CustomerUpgradeItem, make: string, model: string) => void
}) {
  const [make, setMake] = useState<string | null>(null)
  const [model, setModel] = useState<string | null>(null)
  const [modelQuery, setModelQuery] = useState('')
  const [detailItem, setDetailItem] = useState<CustomerUpgradeItem | null>(null)
  const focusedViewRef = useRef<HTMLDivElement>(null)

  const selectedMake = catalog.makes.find((entry) => entry.make === make) ?? null
  const selectedModel = selectedMake?.models.find((entry) => entry.model === model) ?? null
  const focusedOnModel = Boolean(selectedMake && selectedModel)

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
    if (focusedOnModel) focusedViewRef.current?.focus({ preventScroll: true })
  }, [focusedOnModel, model])

  const filteredModels = useMemo(() => {
    if (!selectedMake) return []
    const q = modelQuery.trim().toLowerCase()
    if (!q) return selectedMake.models
    return selectedMake.models.filter((entry) => entry.model.toLowerCase().includes(q))
  }, [selectedMake, modelQuery])

  const groupedUpgrades = useMemo(() => {
    if (!selectedModel) return []
    const groups = new Map<string, CustomerUpgradeItem[]>()
    for (const item of selectedModel.upgrades) {
      if (!groups.has(item.category)) groups.set(item.category, [])
      groups.get(item.category)!.push(item)
    }
    const ordered = [
      ...UPGRADE_CATEGORY_ORDER.filter((category) => groups.has(category)),
      ...[...groups.keys()].filter((category) => !UPGRADE_CATEGORY_ORDER.includes(category as (typeof UPGRADE_CATEGORY_ORDER)[number])),
    ]
    return ordered.map((category) => ({ category, items: groups.get(category)! }))
  }, [selectedModel])

  function chooseMake(nextMake: string) {
    setMake(nextMake)
    setModel(null)
    setModelQuery('')
    setDetailItem(null)
  }

  function chooseModel(nextModel: string) {
    setModel(nextModel)
    setModelQuery('')
    setDetailItem(null)
  }

  function changeModel() {
    setModel(null)
    setModelQuery('')
    setDetailItem(null)
  }

  return (
    <div className="space-y-5">
      {!focusedOnModel && (
        <>
          <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
            <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-stretch sm:gap-4 sm:p-4">
              <div className="flex min-w-0 flex-1 flex-col justify-center">
                <h2 className="text-base font-semibold">Chainsaw Upgrades</h2>
                <p className="mt-1 text-xs text-gray-500">Choose a make, then a model, to see compatible upgrades.</p>
                <p className="mt-2 text-xs text-[#f05100]">Prices upon request for build.</p>
              </div>
              <UpgradeBannerPhotos className="w-full sm:w-[54%] sm:shrink-0" />
            </div>
          </div>

          <section>
            <p className="text-xs font-medium text-gray-400 mb-2">1. Make</p>
            <div className="grid grid-cols-2 gap-2">
              {catalog.makes.map((entry) => {
                const selected = entry.make === make
                return (
                  <button
                    key={entry.make}
                    type="button"
                    onClick={() => chooseMake(entry.make)}
                    className={`rounded-lg border px-4 py-3 text-sm font-semibold transition ${
                      selected ? 'bg-[#f05100] border-[#f05100] text-white' : 'bg-zinc-900 border-zinc-800 text-white hover:border-zinc-600'
                    }`}
                  >
                    {entry.make}
                  </button>
                )
              })}
            </div>
          </section>

          {selectedMake && (
            <section>
              <p className="text-xs font-medium text-gray-400 mb-2">2. Model</p>
              <input
                type="search"
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
                placeholder={`Search ${selectedMake.make} models`}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm mb-2"
              />
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
                {filteredModels.map((entry) => {
                  const selected = entry.model === model
                  return (
                    <button
                      key={entry.model}
                      type="button"
                      onClick={() => chooseModel(entry.model)}
                      className={`rounded-lg border px-3 py-2.5 text-left text-xs font-medium transition ${
                        selected ? 'bg-[#f05100] border-[#f05100] text-white' : 'bg-zinc-900 border-zinc-800 text-gray-200 hover:border-zinc-600'
                      }`}
                    >
                      {entry.model}
                    </button>
                  )
                })}
              </div>
              {filteredModels.length === 0 && <p className="text-xs text-gray-500 mt-2">No models match that search.</p>}
            </section>
          )}
        </>
      )}

      {selectedMake && selectedModel && (
        <section ref={focusedViewRef} tabIndex={-1} className="space-y-4 outline-none">
          <div>
            <button
              type="button"
              onClick={changeModel}
              className="mb-3 inline-flex items-center rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:border-zinc-500"
            >
              ← Change model
            </button>
            <p className="text-sm font-semibold">
              {selectedMake.make} {selectedModel.model}
            </p>
            <p className="text-xs text-gray-500 mt-1">{selectedModel.upgrades.length} compatible {selectedModel.upgrades.length === 1 ? 'upgrade' : 'upgrades'}</p>
            <p className="text-xs text-[#f05100] mt-1">{QUOTE_ON_REQUEST_DISCLAIMER}</p>
          </div>

          {groupedUpgrades.length === 0 ? (
            <p className="text-sm text-gray-500">No upgrades listed for this model yet.</p>
          ) : (
            groupedUpgrades.map((group) => (
              <div key={group.category} className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[#f05100]">{group.category}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {group.items.map((item) => {
                    const key = upgradeCartKey(item.id, selectedMake.make, selectedModel.model)
                    const qty = qtyByKey[key] || 0
                    const availability = upgradeAvailabilityLabel(item)
                    return (
                      <article key={item.id} className="bg-zinc-900 border border-zinc-800 rounded-lg overflow-hidden flex flex-col">
                        <button
                          type="button"
                          onClick={() => setDetailItem(item)}
                          className="h-40 sm:h-48 bg-zinc-800 flex items-center justify-center relative"
                          aria-label={`View details for ${item.title}`}
                        >
                          {item.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={item.imageUrl} alt={item.title} className="w-full h-full object-contain" />
                          ) : (
                            <span className="text-gray-600 text-xs">No photo</span>
                          )}
                          {availability && (
                            <span className="absolute top-2 left-2 text-[10px] font-semibold bg-black/80 text-amber-400 border border-amber-500/40 rounded px-1.5 py-0.5">
                              {availability}
                            </span>
                          )}
                        </button>
                        <div className="p-3 flex-1 flex flex-col gap-1.5">
                          <button type="button" onClick={() => setDetailItem(item)} className="text-left">
                            <p className="text-sm font-medium leading-snug">{item.title}</p>
                            <p className="text-[11px] text-gray-400 mt-1">{item.variantTitle}</p>
                            {item.summary && <p className="text-[11px] text-gray-500 mt-1 line-clamp-2">{item.summary}</p>}
                          </button>
                          {qty > 0 && (
                            <QtyStepper
                              qty={qty}
                              onChange={(next) => onChangeQty(key, next, item, selectedMake.make, selectedModel.model)}
                              compact
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => setDetailItem(item)}
                            className="mt-auto text-xs font-medium text-white bg-[#f05100] hover:bg-[#d94800] rounded-md py-2"
                          >
                            {qty > 0 ? 'View details' : 'View & request quote'}
                          </button>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </section>
      )}

      {detailItem && selectedMake && selectedModel && (
        <UpgradeDetailModal
          key={detailItem.id}
          item={detailItem}
          make={selectedMake.make}
          model={selectedModel.model}
          qty={qtyByKey[upgradeCartKey(detailItem.id, selectedMake.make, selectedModel.model)] || 0}
          onChangeQty={(next) => onChangeQty(upgradeCartKey(detailItem.id, selectedMake.make, selectedModel.model), next, detailItem, selectedMake.make, selectedModel.model)}
          onClose={() => setDetailItem(null)}
        />
      )}
    </div>
  )
}

function UpgradeDetailModal({
  item,
  make,
  model,
  qty,
  onChangeQty,
  onClose,
}: {
  item: CustomerUpgradeItem
  make: string
  model: string
  qty: number
  onChangeQty: (qty: number) => void
  onClose: () => void
}) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const [galleryIndex, setGalleryIndex] = useState(0)
  const [draftQty, setDraftQty] = useState(qty > 0 ? qty : 1)
  const images = item.galleryImages.length > 0 ? item.galleryImages : item.imageUrl ? [item.imageUrl] : []
  const availability = upgradeAvailabilityLabel(item)
  useLockBodyScroll(true)

  useEffect(() => {
    closeRef.current?.focus()
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' && galleryIndex < images.length - 1) setGalleryIndex((i) => i + 1)
      else if (e.key === 'ArrowLeft' && galleryIndex > 0) setGalleryIndex((i) => i - 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [galleryIndex, images.length, onClose])

  return (
    <div className="fixed inset-0 z-50 bg-black/95 overflow-y-auto p-4">
      <div className="max-w-lg mx-auto bg-zinc-950 border border-zinc-800 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between p-3 border-b border-zinc-800">
          <p className="text-xs text-gray-400">
            {make} {model}
          </p>
          <button ref={closeRef} type="button" onClick={onClose} className="text-sm border border-zinc-700 rounded-lg px-3 py-1.5">
            Close
          </button>
        </div>

        <div className="bg-zinc-900 aspect-[4/3] flex items-center justify-center">
          {images[galleryIndex] ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={images[galleryIndex]} alt={item.title} className="w-full h-full object-contain" />
          ) : (
            <span className="text-gray-600 text-sm">No photo</span>
          )}
        </div>

        {images.length > 1 && (
          <div className="flex gap-2 overflow-x-auto p-3 border-b border-zinc-800">
            {images.map((src, index) => (
              <button
                key={`${src}-${index}`}
                type="button"
                onClick={() => setGalleryIndex(index)}
                className={`h-14 w-14 shrink-0 rounded-md overflow-hidden border ${index === galleryIndex ? 'border-[#f05100]' : 'border-zinc-800'}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt="" className="w-full h-full object-contain bg-zinc-900" />
              </button>
            ))}
          </div>
        )}

        <div className="p-4 space-y-3">
          <div className="rounded-lg border border-[#f05100]/50 bg-[#f05100]/10 px-3 py-2">
            <p className="text-sm font-semibold text-white">{QUOTE_ON_REQUEST_DISCLAIMER}</p>
          </div>

          {availability && <p className="text-xs font-semibold text-amber-400">{availability}</p>}
          <h2 className="text-base font-semibold">{item.title}</h2>
          <p className="text-sm text-gray-300">{item.variantTitle}</p>
          <p className="text-xs text-gray-500">{item.category}</p>
          {item.fitmentModels.length > 0 && (
            <p className="text-xs text-gray-400">Fitment: {item.fitmentModels.join(', ')}</p>
          )}
          {item.summary && <p className="text-sm text-gray-300 whitespace-pre-wrap">{item.summary}</p>}
          {item.details.length > 0 && (
            <div className="space-y-1.5">
              {item.details.map((line, index) => {
                const bullet = line.startsWith('- ')
                return (
                  <p key={index} className={`text-xs text-gray-400 whitespace-pre-wrap ${bullet ? 'pl-3' : ''}`}>
                    {bullet ? `• ${line.slice(2)}` : line}
                  </p>
                )
              })}
            </div>
          )}

          <div className="pt-2 flex items-center justify-between gap-3">
            <QtyStepper qty={draftQty} onChange={(next) => setDraftQty(Math.max(1, Math.min(999, next)))} />
            <button
              type="button"
              onClick={() => {
                onChangeQty(draftQty)
                onClose()
              }}
              className="flex-1 bg-[#f05100] hover:bg-[#d94800] text-white text-sm font-medium py-2.5 rounded-lg"
            >
              {qty > 0 ? 'Update request' : 'Add to quote request'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function QtyStepper({ qty, onChange, compact }: { qty: number; onChange: (qty: number) => void; compact?: boolean }) {
  return (
    <div className={`flex items-center ${compact ? 'justify-between' : ''} gap-1`}>
      <button
        type="button"
        onClick={() => onChange(qty - 1)}
        disabled={qty <= 0}
        className="w-8 h-8 shrink-0 rounded-md border border-zinc-700 disabled:opacity-30 flex items-center justify-center"
        aria-label="Decrease quantity"
      >
        −
      </button>
      <span className="w-6 text-center text-sm">{qty}</span>
      <button
        type="button"
        onClick={() => onChange(qty + 1)}
        className="w-8 h-8 shrink-0 rounded-md border border-zinc-700 flex items-center justify-center"
        aria-label="Increase quantity"
      >
        +
      </button>
    </div>
  )
}
