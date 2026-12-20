import Link from 'next/link'
import UpgradeBannerPhotos from './UpgradeBannerPhotos'

export default function UpgradesCalloutBanner({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="group mx-4 mt-3 block overflow-hidden rounded-xl border-2 border-[#f05100] bg-zinc-950 animate-upgrades-callout-pulse transition hover:border-[#ffb347] hover:bg-[#1a0d06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffb347]"
    >
      <div className="flex flex-col gap-2 p-2 sm:flex-row sm:items-stretch sm:gap-3 sm:p-2.5">
        <div className="flex min-w-0 flex-1 items-start gap-2 sm:py-0.5">
          <span className="relative mt-1 flex h-3 w-3 shrink-0">
            <span className="absolute inline-flex h-full w-full rounded-full bg-[#ffb347] opacity-90 animate-upgrades-dot-ping" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-[#f05100] ring-2 ring-[#ffb347]" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <p className="text-sm font-extrabold leading-tight tracking-tight text-white sm:text-base">
              Performance Saw Modifications & Upgrades — Sold Here
            </p>
            <p className="mt-0.5 text-xs font-medium text-[#ffb347] sm:text-sm">Custom STIHL & Echo upgrades · Prices upon request for build</p>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <span className="inline-flex w-fit items-center rounded-lg bg-[#f05100] px-3 py-1.5 text-xs font-extrabold text-white shadow-[0_0_18px_rgba(240,81,0,0.85)] animate-upgrades-cta-pulse transition group-hover:bg-[#ff6a1a] group-hover:shadow-[0_0_24px_rgba(255,179,71,0.95)] sm:px-3.5 sm:py-2 sm:text-sm">
                See what we can install for you →
              </span>
              <div className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-[#f05100]/60 bg-black/40 px-2 py-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/images/upgrades/westcoast-saw-logo.png"
                  alt="Westcoast Saw"
                  className="h-6 w-auto max-w-[132px] object-contain object-left sm:h-7 sm:max-w-[156px]"
                />
                <p className="text-[10px] font-extrabold uppercase leading-tight tracking-wide text-[#ffb347] sm:text-[11px]">
                  Proud Westcoast Saw Dealer
                </p>
              </div>
            </div>
          </div>
        </div>
        <UpgradeBannerPhotos compact className="w-full sm:w-[46%] sm:shrink-0" />
      </div>
    </Link>
  )
}
