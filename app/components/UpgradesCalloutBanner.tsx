import Link from 'next/link'

export default function UpgradesCalloutBanner({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="block mx-4 mt-4 rounded-xl border border-[#f05100]/50 bg-zinc-950 p-4 animate-upgrades-callout-pulse"
    >
      <div className="flex items-start gap-3">
        <span className="relative mt-1.5 flex h-2.5 w-2.5 shrink-0">
          <span className="absolute inline-flex h-full w-full rounded-full bg-[#f05100] opacity-75 animate-ping" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#f05100]" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-white leading-snug">Performance Saw Modifications & Upgrades — Sold Here</p>
          <p className="text-xs text-gray-400 mt-1">Custom STIHL & Echo upgrades · Prices upon request for build</p>
          <span className="inline-flex mt-3 items-center rounded-lg bg-[#f05100] px-3 py-1.5 text-xs font-semibold text-white">
            Explore Upgrades →
          </span>
        </div>
      </div>
    </Link>
  )
}
