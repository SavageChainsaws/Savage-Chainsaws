'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { submitOrderRequestAction, type OrderAccessInput } from '../actions/orderSubmit'
import { submitUpgradeInquiryAction } from '../actions/upgradeInquiry'
import ChainsawUpgradesSection from './ChainsawUpgradesSection'
import {
  QUOTE_ON_REQUEST_DISCLAIMER,
  type CustomerUpgradeCatalog,
  type CustomerUpgradeItem,
  type UpgradeCartLine,
} from '@/lib/orderPage/chainsawUpgradesShared'

export default function UpgradesPageClient({
  catalog,
  returnPath,
  access,
  customerName,
}: {
  catalog: CustomerUpgradeCatalog
  returnPath: string | null
  access: OrderAccessInput | null
  customerName: string | null
}) {
  const [upgradeLinesByKey, setUpgradeLinesByKey] = useState<Record<string, UpgradeCartLine>>({})
  const [view, setView] = useState<'browse' | 'review' | 'done'>('browse')
  const [notes, setNotes] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [requestNumber, setRequestNumber] = useState<string | null>(null)
  const submissionIdRef = useRef<string>(crypto.randomUUID())

  const setUpgradeQty = useCallback((key: string, qty: number, item: CustomerUpgradeItem, make: string, model: string) => {
    const nextQty = Math.max(0, Math.min(999, qty))
    setUpgradeLinesByKey((prev) => {
      if (nextQty <= 0) {
        const next = { ...prev }
        delete next[key]
        return next
      }
      return {
        ...prev,
        [key]: {
          key,
          id: item.id,
          make,
          model,
          title: item.title,
          variantTitle: item.variantTitle,
          category: item.category,
          imageUrl: item.imageUrl,
          qty: nextQty,
        },
      }
    })
  }, [])

  const upgradeLines = useMemo(() => Object.values(upgradeLinesByKey).filter((line) => line.qty > 0), [upgradeLinesByKey])
  const upgradeQtyByKey = useMemo(() => {
    const map: Record<string, number> = {}
    for (const line of upgradeLines) map[line.key] = line.qty
    return map
  }, [upgradeLines])

  async function handleSubmit() {
    setSubmitting(true)
    setSubmitError('')
    const honeypot = (document.getElementById('upgrade-honeypot') as HTMLInputElement | null)?.value || ''
    const lines = upgradeLines.map((l) => ({ id: l.id, make: l.make, model: l.model, qty: l.qty }))

    if (access) {
      const result = await submitOrderRequestAction({
        access,
        submissionId: submissionIdRef.current,
        lines: [],
        upgradeLines: lines,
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
      return
    }

    const result = await submitUpgradeInquiryAction({
      submissionId: submissionIdRef.current,
      name,
      phone,
      email,
      notes,
      honeypot,
      upgradeLines: lines,
    })
    setSubmitting(false)
    if (!result.ok) {
      setSubmitError(result.error)
      return
    }
    setView('done')
  }

  if (view === 'done') {
    return (
      <main className="min-h-screen bg-black text-white flex items-center justify-center p-4">
        <div className="max-w-md text-center space-y-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/images/logo.png" alt="Savage Chainsaws" className="h-14 w-14 mx-auto object-contain" />
          <h1 className="text-xl font-bold">Quote request received</h1>
          <p className="text-gray-400">
            {requestNumber ? `Reference ${requestNumber}. ` : ''}
            Savage Chainsaws will review these upgrades and follow up with a quote.
          </p>
          {returnPath && (
            <Link href={returnPath} className="inline-block text-sm text-[#f05100] hover:underline">
              ← Back to Supplies
            </Link>
          )}
        </div>
      </main>
    )
  }

  return (
    <>
      <main className={`min-h-screen bg-black text-white pb-24 ${view === 'browse' ? '' : 'hidden'}`}>
        <header className="sticky top-0 z-10 bg-black border-b border-zinc-800">
          <div className="p-4 flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/images/logo.png" alt="Savage Chainsaws" className="h-9 w-9 object-contain" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold truncate">Chainsaw Upgrades</p>
              <p className="text-xs text-gray-500 truncate">{customerName || 'Savage Chainsaws'}</p>
            </div>
            {returnPath && (
              <Link href={returnPath} className="shrink-0 text-xs text-gray-300 hover:text-white">
                ← Back to Supplies
              </Link>
            )}
          </div>
        </header>

        <div className="p-4">
          <ChainsawUpgradesSection catalog={catalog} qtyByKey={upgradeQtyByKey} onChangeQty={setUpgradeQty} />
        </div>

        {upgradeLines.length > 0 && view === 'browse' && (
          <div className="fixed bottom-0 left-0 right-0 bg-black border-t border-zinc-800 p-4">
            <button
              onClick={() => setView('review')}
              className="w-full bg-[#f05100] hover:bg-[#d94800] text-white font-medium py-3 rounded-lg transition"
            >
              Review quote request ({upgradeLines.length} {upgradeLines.length === 1 ? 'item' : 'items'})
            </button>
          </div>
        )}
      </main>

      {view === 'review' && (
        <main className="min-h-screen bg-black text-white pb-28">
          <header className="sticky top-0 bg-black border-b border-zinc-800 p-4 flex items-center justify-between">
            <button onClick={() => setView('browse')} className="text-sm text-gray-400 hover:text-white">
              ← Back
            </button>
            <h1 className="text-sm font-semibold">Review quote request</h1>
            <span />
          </header>

          <div className="p-4 space-y-3">
            {upgradeLines.length === 0 && <p className="text-gray-500 text-sm">No upgrades selected yet.</p>}
            {upgradeLines.map((l) => (
              <div key={l.key} className="flex flex-col gap-3 bg-zinc-900 border border-zinc-800 rounded-lg p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium leading-snug">{l.title}</p>
                  <p className="text-xs text-gray-500">
                    {l.make} {l.model} · {l.variantTitle}
                  </p>
                  <p className="text-xs text-[#f05100] mt-1">{QUOTE_ON_REQUEST_DISCLAIMER}</p>
                </div>
                <div className="flex justify-end">
                  <QtyStepper
                    qty={l.qty}
                    onChange={(q) =>
                      setUpgradeQty(
                        l.key,
                        q,
                        {
                          id: l.id,
                          make: l.make,
                          category: l.category,
                          title: l.title,
                          variantTitle: l.variantTitle,
                          fitmentModels: [],
                          summary: null,
                          details: [],
                          imageUrl: l.imageUrl,
                          galleryImages: [],
                          available: true,
                          comingSoon: false,
                        },
                        l.make,
                        l.model
                      )
                    }
                  />
                </div>
              </div>
            ))}

            {upgradeLines.length > 0 && <p className="text-xs text-gray-400">{QUOTE_ON_REQUEST_DISCLAIMER}</p>}

            {!access && (
              <div className="space-y-2">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value.slice(0, 200))}
                  placeholder="Your name"
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm"
                />
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.slice(0, 40))}
                  placeholder="Phone"
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm"
                />
                <input
                  value={email}
                  onChange={(e) => setEmail(e.target.value.slice(0, 320))}
                  placeholder="Email"
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm"
                />
              </div>
            )}

            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value.slice(0, 2000))}
              placeholder="Notes for Savage Chainsaws (optional)"
              className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm min-h-[80px]"
            />

            <input
              id="upgrade-honeypot"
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
              disabled={submitting || upgradeLines.length === 0}
              className="w-full bg-[#f05100] hover:bg-[#d94800] disabled:opacity-50 text-white font-medium py-3 rounded-lg transition"
            >
              {submitting ? 'Submitting...' : 'Request a quote'}
            </button>
          </div>
        </main>
      )}
    </>
  )
}

function QtyStepper({ qty, onChange }: { qty: number; onChange: (qty: number) => void }) {
  return (
    <div className="flex items-center gap-1">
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
