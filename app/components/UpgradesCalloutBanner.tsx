import Link from 'next/link'
import UpgradeBannerPhotos from './UpgradeBannerPhotos'

export default function UpgradesCalloutBanner({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="mx-4 mt-4 block overflow-hidden rounded-xl border border-[#f05100]/50 bg-zinc-950 animate-upgrades-callout-pulse"
    >
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-stretch sm:gap-4 sm:p-4">
        <div className="flex min-w-0 flex-1 items-start gap-3 sm:py-1">
          <span className="relative mt-1.5 flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-[#f05100] opacity-75 animate-ping" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[#f05100]" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold leading-snug text-white">Performance Saw Modifications & Upgrades — Sold Here</p>
            <p className="mt-1 text-xs text-gray-400">Custom STIHL & Echo upgrades · Prices upon request for build</p>
            <span className="mt-3 inline-flex items-center rounded-lg bg-[#f05100] px-3 py-1.5 text-xs font-semibold text-white">
              Explore Upgrades →
            </span>
          </div>
        </div>
        <UpgradeBannerPhotos className="w-full sm:w-[54%] sm:shrink-0" />
      </div>
    </Link>
  )
}
