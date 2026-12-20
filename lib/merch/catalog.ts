// Shop merch lineup. Swap imageSrc, copy, or priceLabel here when real
// photos, styles, or retail prices are ready - the /merch page reads
// this list as-is and never invents a dollar amount.

export type MerchStatus = 'available' | 'coming_soon'

export type MerchItem = {
  id: string
  name: string
  status: MerchStatus
  statusLabel: string
  description: string
  // Display string only. Null means the card shows no price line at all
  // (coming-soon items). Never a fabricated number.
  priceLabel: string | null
  imageSrc: string
  imageAlt: string
  orderable: boolean
  ctaLabel: string
}

export const MERCH_PLACEHOLDER_IMAGE = '/images/logo.png'

export const MERCH_ITEMS: MerchItem[] = [
  {
    id: 'shirts',
    name: 'Savage Chainsaws Shirts',
    status: 'available',
    statusLabel: 'Available Now · Made to Order',
    description: 'Official Savage Chainsaws shop shirts, made to order.',
    priceLabel: 'Made to order — sizes & pricing on request',
    imageSrc: MERCH_PLACEHOLDER_IMAGE,
    imageAlt: 'Savage Chainsaws logo',
    orderable: true,
    ctaLabel: 'Request a shirt',
  },
  {
    id: 'hats',
    name: 'Savage Chainsaws Hats',
    status: 'coming_soon',
    statusLabel: 'Coming Soon',
    description: 'Official Savage Chainsaws shop hats. Styles and photos coming soon.',
    priceLabel: null,
    imageSrc: MERCH_PLACEHOLDER_IMAGE,
    imageAlt: 'Savage Chainsaws logo',
    orderable: false,
    ctaLabel: 'Coming Soon',
  },
  {
    id: 'scrench-holders',
    name: 'Custom Powder-Coated Scrench Holders (Belt Clip)',
    status: 'coming_soon',
    statusLabel: 'Coming Soon',
    description:
      'Custom in-house powder-coated scrench holders with heavy-duty belt clips, made by Savage Chainsaws. Custom color options coming soon.',
    priceLabel: null,
    imageSrc: MERCH_PLACEHOLDER_IMAGE,
    imageAlt: 'Savage Chainsaws logo',
    orderable: false,
    ctaLabel: 'Coming Soon',
  },
]

export const MERCH_CONTACT = {
  phoneDisplay: '(407) 375-8199',
  phoneTel: '+14073758199',
  email: 'service@savagechainsaws.com',
} as const

export function buildShirtRequestMessage(note: string): string {
  const trimmed = note.trim()
  const base = "Hi, I'd like to request a Savage Chainsaws shirt. Sizes and pricing on request."
  return trimmed ? `${base} ${trimmed}` : base
}
