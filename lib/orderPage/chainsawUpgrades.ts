import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  QUOTE_ON_REQUEST_DISCLAIMER,
  UPGRADE_CATEGORY_ORDER,
  UPGRADE_SKU_PREFIX,
  sanitizeUpgradeCopy,
  type CustomerUpgradeCatalog,
  type CustomerUpgradeItem,
  type CustomerUpgradeMake,
  type CustomerUpgradeModel,
} from './chainsawUpgradesShared'

export {
  CHAINSAW_UPGRADES_CATEGORY_SLUG,
  CHAINSAW_UPGRADES_CATEGORY_NAME,
  QUOTE_ON_REQUEST_DISCLAIMER,
  UPGRADE_SKU_PREFIX,
  UPGRADE_CATEGORY_ORDER,
  isUpgradeSku,
  upgradeCartKey,
} from './chainsawUpgradesShared'
export type {
  CustomerUpgradeCatalog,
  CustomerUpgradeItem,
  CustomerUpgradeMake,
  CustomerUpgradeModel,
} from './chainsawUpgradesShared'

export type ResolvedUpgradeLine = {
  id: string
  sku: string
  make: string
  model: string
  name: string
  specs: string
  category: string
  qty: number
}

type RawUpgrade = {
  make?: unknown
  models?: unknown
  category?: unknown
  title?: unknown
  variant_title?: unknown
  specs?: { summary?: unknown; details?: unknown } | null
  image_url?: unknown
  gallery_images?: unknown
  available?: unknown
  coming_soon?: unknown
}

type RawCatalog = {
  makes?: {
    make?: unknown
    models?: {
      model?: unknown
      upgrades?: RawUpgrade[]
    }[]
  }[]
}

let cachedCatalog: CustomerUpgradeCatalog | null = null
let cachedLookup: Map<string, { item: CustomerUpgradeItem; modelsByMake: Map<string, Set<string>> }> | null = null

function catalogPath(): string {
  return join(process.cwd(), 'data/chainsaw-upgrades-stihl-echo.json')
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim())
}

function httpsUrl(value: unknown): string | null {
  const raw = asString(value)
  if (!raw) return null
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

export function upgradeIdFor(make: string, title: string, variantTitle: string): string {
  const digest = createHash('sha256').update(`${make}\0${title}\0${variantTitle}`).digest('hex').slice(0, 16)
  return `${UPGRADE_SKU_PREFIX}${digest}`
}

function toCustomerItem(raw: RawUpgrade, fallbackMake: string): CustomerUpgradeItem | null {
  const make = asString(raw.make) || fallbackMake
  const title = asString(raw.title)
  const variantTitle = asString(raw.variant_title)
  const category = asString(raw.category)
  if (!make || !title || !variantTitle || !category) return null

  const gallery = asStringArray(raw.gallery_images).map(httpsUrl).filter((url): url is string => !!url)
  const imageUrl = httpsUrl(raw.image_url) || gallery[0] || null
  const details = asStringArray(raw.specs?.details).map(sanitizeUpgradeCopy).filter(Boolean)
  const summaryRaw = asString(raw.specs?.summary)
  const summary = summaryRaw ? sanitizeUpgradeCopy(summaryRaw) || null : null
  const displayTitle = sanitizeUpgradeCopy(title) || title
  const displayVariant = sanitizeUpgradeCopy(variantTitle) || variantTitle

  return {
    id: upgradeIdFor(make, title, variantTitle),
    make,
    category: sanitizeUpgradeCopy(category) || category,
    title: displayTitle,
    variantTitle: displayVariant,
    fitmentModels: asStringArray(raw.models),
    summary,
    details,
    imageUrl,
    galleryImages: gallery.length > 0 ? gallery : imageUrl ? [imageUrl] : [],
    available: raw.available !== false,
    comingSoon: raw.coming_soon === true,
  }
}

function categoryRank(category: string): number {
  const index = UPGRADE_CATEGORY_ORDER.indexOf(category as (typeof UPGRADE_CATEGORY_ORDER)[number])
  return index === -1 ? UPGRADE_CATEGORY_ORDER.length : index
}

function loadRawCatalog(): RawCatalog {
  return JSON.parse(readFileSync(catalogPath(), 'utf8')) as RawCatalog
}

export function getCustomerUpgradeCatalog(): CustomerUpgradeCatalog {
  if (cachedCatalog) return cachedCatalog

  const raw = loadRawCatalog()
  const makes: CustomerUpgradeMake[] = []

  for (const rawMake of raw.makes || []) {
    const make = asString(rawMake.make)
    if (!make) continue
    const models: CustomerUpgradeModel[] = []
    for (const rawModel of rawMake.models || []) {
      const model = asString(rawModel.model)
      if (!model) continue
      const upgrades: CustomerUpgradeItem[] = []
      const seen = new Set<string>()
      for (const rawUpgrade of rawModel.upgrades || []) {
        const item = toCustomerItem(rawUpgrade, make)
        if (!item || seen.has(item.id)) continue
        seen.add(item.id)
        upgrades.push(item)
      }
      upgrades.sort((a, b) => categoryRank(a.category) - categoryRank(b.category) || a.title.localeCompare(b.title) || a.variantTitle.localeCompare(b.variantTitle))
      models.push({ model, upgrades })
    }
    makes.push({ make, models })
  }

  cachedCatalog = {
    disclaimer: QUOTE_ON_REQUEST_DISCLAIMER,
    makes,
  }
  return cachedCatalog
}

function getUpgradeLookup() {
  if (cachedLookup) return cachedLookup
  const lookup = new Map<string, { item: CustomerUpgradeItem; modelsByMake: Map<string, Set<string>> }>()
  for (const make of getCustomerUpgradeCatalog().makes) {
    for (const model of make.models) {
      for (const item of model.upgrades) {
        const existing = lookup.get(item.id)
        if (!existing) {
          lookup.set(item.id, { item, modelsByMake: new Map([[make.make, new Set([model.model])]]) })
        } else {
          if (!existing.modelsByMake.has(make.make)) existing.modelsByMake.set(make.make, new Set())
          existing.modelsByMake.get(make.make)!.add(model.model)
        }
      }
    }
  }
  cachedLookup = lookup
  return lookup
}

export function resolveUpgradeRequestLine(input: {
  id: unknown
  make: unknown
  model: unknown
  qty: unknown
}): { ok: true; line: ResolvedUpgradeLine } | { ok: false; error: string } {
  const id = asString(input.id)
  const make = asString(input.make)
  const model = asString(input.model)
  const qty = Number(input.qty)
  if (!id || !make || !model || !Number.isInteger(qty) || qty <= 0) {
    return { ok: false, error: 'This order could not be submitted - please refresh and try again.' }
  }

  const found = getUpgradeLookup().get(id)
  if (!found) return { ok: false, error: 'One or more items are no longer available. Please refresh and try again.' }
  const models = found.modelsByMake.get(make)
  if (!models || !models.has(model)) {
    return { ok: false, error: 'One or more items are no longer available. Please refresh and try again.' }
  }

  const item = found.item
  return {
    ok: true,
    line: {
      id: item.id,
      sku: item.id,
      make,
      model,
      name: `${item.title} (${item.variantTitle})`,
      specs: `${make} ${model} · ${item.category}`,
      category: item.category,
      qty,
    },
  }
}

export function customerUpgradeCatalogJsonHasForbiddenFields(catalog: CustomerUpgradeCatalog): string[] {
  const blob = JSON.stringify(catalog)
  const hits: string[] = []
  if (/\$\s*\d/.test(blob)) hits.push('dollar amount')
  if (/wholesale/i.test(blob)) hits.push('wholesale')
  if (/westcoastsawwholesale/i.test(blob)) hits.push('supplier url')
  if (/westcoast/i.test(blob)) hits.push('supplier name')
  if (/\bWCS\b/.test(blob)) hits.push('supplier abbreviation')
  if (/"source(_url)?"/.test(blob)) hits.push('source field')
  if (/\b(cost|dealer|margin|supplier)\b/i.test(blob)) hits.push('cost/dealer/margin/supplier')
  return hits
}
