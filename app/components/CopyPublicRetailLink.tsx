'use client'

import { useState } from 'react'
import { PUBLIC_RETAIL_CATALOG_URL } from '@/lib/orderPage/quotePrice'

export default function CopyPublicRetailLink({
  variant = 'compact',
}: {
  variant?: 'compact' | 'button'
}) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(PUBLIC_RETAIL_CATALOG_URL)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  if (variant === 'button') {
    return (
      <button
        type="button"
        onClick={copy}
        className={`text-xs px-3 py-1.5 rounded-lg border transition ${
          copied ? 'bg-green-600 border-green-600 text-white' : 'border-zinc-600 hover:border-orange-500 text-white'
        }`}
      >
        {copied ? 'Copied!' : 'Copy Public Retail Link'}
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="shrink-0 text-xs bg-orange-600 hover:bg-orange-500 text-white font-medium px-2.5 py-1 rounded-lg transition"
    >
      {copied ? 'Copied!' : 'Copy Public Retail Link'}
    </button>
  )
}
