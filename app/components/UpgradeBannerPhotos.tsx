const PHOTOS = [
  {
    src: '/images/upgrades/stihl-500i-bark-box.jpg',
    alt: 'Modified STIHL MS 500i chainsaw with Bark Box muffler cover and felling dogs',
    caption: 'MS 500i · Bark Box & Dogs',
    objectPosition: 'object-[center_62%]',
  },
  {
    src: '/images/upgrades/stihl-201t-upgrade-kit.png',
    alt: 'Modified STIHL MS 201T billet top-handle muffler and 4-point felling dog upgrade',
    caption: 'MS 201T · Muffler & 4-Pt Dogs',
    objectPosition: 'object-center',
  },
] as const

export default function UpgradeBannerPhotos({
  className = '',
  compact = false,
}: {
  className?: string
  compact?: boolean
}) {
  const frameClass = compact
    ? 'relative min-h-[96px] overflow-hidden rounded-md border border-zinc-700/80 bg-zinc-900 sm:min-h-[124px]'
    : 'relative min-h-[148px] overflow-hidden rounded-lg border border-zinc-700/80 bg-zinc-900 sm:min-h-[188px]'
  const captionClass = compact
    ? 'absolute bottom-0.5 left-0.5 right-0.5 truncate rounded bg-black/65 px-1 py-0.5 text-[8px] font-medium leading-tight text-white sm:text-[9px]'
    : 'absolute bottom-1 left-1 right-1 truncate rounded bg-black/65 px-1.5 py-0.5 text-[9px] font-medium leading-tight text-white sm:text-[10px]'

  return (
    <div className={`grid grid-cols-2 ${compact ? 'gap-1.5' : 'gap-2'} ${className}`}>
      {PHOTOS.map((photo) => (
        <figure key={photo.src} className={frameClass}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={photo.src}
            alt={photo.alt}
            className={`absolute inset-0 h-full w-full object-cover ${photo.objectPosition}`}
          />
          <figcaption className={captionClass}>{photo.caption}</figcaption>
        </figure>
      ))}
    </div>
  )
}
