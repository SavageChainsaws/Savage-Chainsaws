import Link from 'next/link'
import UpgradeBannerPhotos from './UpgradeBannerPhotos'

export default function UpgradesCalloutBanner({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="group mx-4 mt-4 block overflow-hidden rounded-xl border-2 border-[#f05100] bg-zinc-950 animate-upgrades-callout-pulse transition hover:border-[#ffb347] hover:bg-[#1a0d06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffb347]"
    >
      <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-stretch sm:gap-4 sm:p-4">
        <div className="flex min-w-0 flex-1 items-start gap-3 sm:py-1">
          <span className="relative mt-1.5 flex h-3.5 w-3.5 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-[#ffb347] opacity-90 animate-upgrades-dot-ping" />
            <span className="relative inline-flex h-3.5 w-3.5 rounded-full bg-[#f05100] ring-2 ring-[#ffb347]" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <p className="text-base font-extrabold leading-snug tracking-tight text-white sm:text-lg">
              Performance Saw Modifications & Upgrades — Sold Here
            </p>
            <p className="mt-1 text-sm font-medium text-[#ffb347]">Custom STIHL & Echo upgrades · Prices upon request for build</p>
            <span className="mt-3 inline-flex w-fit items-center rounded-lg bg-[#f05100] px-4 py-2.5 text-sm font-extrabold text-white shadow-[0_0_18px_rgba(240,81,0,0.85)] animate-upgrades-cta-pulse transition group-hover:bg-[#ff6a1a] group-hover:shadow-[0_0_24px_rgba(255,179,71,0.95)]">
              See what we can install for you →
            </span>
            <div className="mt-3 inline-flex w-fit max-w-full flex-col gap-1.5 rounded-lg border border-[#f05100]/60 bg-black/40 px-2.5 py-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/images/upgrades/westcoast-saw-logo.png"
                alt="Westcoast Saw"
                className="h-8 w-auto max-w-[180px] object-contain object-left sm:h-9 sm:max-w-[210px]"
              />
              <p className="text-[11px] font-extrabold uppercase tracking-wide text-[#ffb347] sm:text-xs">
                Proud Westcoast Saw Dealer
              </p>
            </div>
          </div>
        </div>
        <UpgradeBannerPhotos className="w-full sm:w-[54%] sm:shrink-0" />
      </div>
    </Link>
  )
}
