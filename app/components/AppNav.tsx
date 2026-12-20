'use client'

import Link from 'next/link'

export default function AppNav() {
  return (
    <div className="flex flex-wrap gap-2">
      <Link
        href="/resources"
        className="border border-zinc-600 hover:border-orange-500 text-xs px-3 py-1.5 rounded-lg"
      >
        Videos
      </Link>
      <Link
        href="/merch"
        className="border border-orange-500 text-orange-400 hover:bg-orange-500/10 text-xs px-3 py-1.5 rounded-lg"
      >
        Merch
      </Link>
    </div>
  )
}