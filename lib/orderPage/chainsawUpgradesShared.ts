export const CHAINSAW_UPGRADES_CATEGORY_SLUG = 'chainsaw-upgrades'
export const CHAINSAW_UPGRADES_CATEGORY_NAME = 'Chainsaw Upgrades'
export const QUOTE_ON_REQUEST_DISCLAIMER = 'Prices upon request for build.'
export const UPGRADE_SKU_PREFIX = 'UPG-'

export const UPGRADE_CATEGORY_ORDER = [
  'Chainsaw Kits',
  'Bark Box® Muffler Covers',
  'Felling Dogs',
  'Clutch Covers',
  'Air Cleaner Systems',
  'Top Handle Mufflers',
  "Faller's Suspension Kits",
  'Exhaust Ports & Pipes',
  'Replacement Parts',
] as const

export type CustomerUpgradeItem = {
  id: string
  make: string
  category: string
  title: string
  variantTitle: string
  fitmentModels: string[]
  summary: string | null
  details: string[]
  imageUrl: string | null
  galleryImages: string[]
  available: boolean
  comingSoon: boolean
}

export type CustomerUpgradeModel = {
  model: string
  upgrades: CustomerUpgradeItem[]
}

export type CustomerUpgradeMake = {
  make: string
  models: CustomerUpgradeModel[]
}

export type CustomerUpgradeCatalog = {
  disclaimer: string
  makes: CustomerUpgradeMake[]
}

export type UpgradeCartLine = {
  key: string
  id: string
  make: string
  model: string
  title: string
  variantTitle: string
  category: string
  imageUrl: string | null
  qty: number
}

export function isUpgradeSku(sku: string): boolean {
  return sku.startsWith(UPGRADE_SKU_PREFIX)
}

export function upgradeCartKey(id: string, make: string, model: string): string {
  return `${id}::${make}::${model}`
}

export function upgradeAvailabilityLabel(item: Pick<CustomerUpgradeItem, 'available' | 'comingSoon'>): string | null {
  if (item.comingSoon) return 'Coming Soon'
  if (!item.available) return 'Currently Out of Stock'
  return null
}

// Customer-facing copy must never name the wholesale supplier. Product
// titles in the source catalog include that brand; strip it before
// anything reaches the browser.
export function sanitizeUpgradeCopy(text: string): string {
  return text
    .replace(/Westcoast Saw(?:\s+Wholesale)?®?/gi, '')
    .replace(/\bWCS\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/^[\s,;:.-]+/, '')
    .trim()
}
