// Pure customer order-sheet pricing. Callers apply this SERVER-SIDE and
// must never send dealerCost, listPrice, minMarginPct, or the formula
// itself to a non-admin client.

export const FULL_RETAIL_CATEGORY_SLUGS = new Set(['mower-blades'])

export type MarginPriceInput = {
  catalogPrice: number | null
  dealerCost: number | null
  listPrice: number | null
  minMarginPct: number | null
  categorySlug: string
  name: string
  subcategory?: string | null
  notes?: string | null
  specs?: string | null
  priceOverride?: boolean
}

export function isQuoteOnRequestPrice(price: number | null | undefined): boolean {
  return price == null || !Number.isFinite(price) || price <= 0
}

export function isFullRetailCategory(categorySlug: string | null | undefined): boolean {
  return !!categorySlug && FULL_RETAIL_CATEGORY_SLUGS.has(categorySlug)
}

export function isOemCatalogItem(item: {
  name?: string | null
  subcategory?: string | null
  notes?: string | null
  specs?: string | null
}): boolean {
  const haystack = [item.name, item.subcategory, item.notes, item.specs].filter(Boolean).join(' ')
  return /\boem\b/i.test(haystack)
}

// Round UP to the next charm price ending in .99. A value that already
// ends in .99 is kept. Whole-dollar amounts go to that same dollar's
// .99 (10.00 -> 10.99), never down to the previous dollar.
export function roundUpToCharmPrice(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return raw
  const cents = Math.round(raw * 100)
  if (cents % 100 === 99) return cents / 100
  const dollars = Math.floor(cents / 100)
  const sameDollarCharmCents = dollars * 100 + 99
  if (sameDollarCharmCents >= cents) return sameDollarCharmCents / 100
  return ((dollars + 1) * 100 + 99) / 100
}

function isUsableMargin(minMarginPct: number | null): minMarginPct is number {
  return minMarginPct != null && Number.isFinite(minMarginPct) && minMarginPct >= 0 && minMarginPct < 95
}

function isUsableCost(dealerCost: number | null): dealerCost is number {
  return dealerCost != null && Number.isFinite(dealerCost) && dealerCost > 0
}

// Effective customer-facing price. Quote-on-request, OEM, full-retail
// categories, explicit overrides, a missing margin, and a missing cost
// all keep the stored catalog price.
export function computeCustomerItemPrice(input: MarginPriceInput): number {
  const catalogPrice = input.catalogPrice
  if (isQuoteOnRequestPrice(catalogPrice)) return catalogPrice == null || !Number.isFinite(catalogPrice) ? 0 : catalogPrice
  if (!isUsableMargin(input.minMarginPct)) return catalogPrice as number
  if (input.priceOverride) return catalogPrice as number
  if (isFullRetailCategory(input.categorySlug)) return catalogPrice as number
  if (isOemCatalogItem(input)) return catalogPrice as number
  if (!isUsableCost(input.dealerCost)) return catalogPrice as number

  const raw = input.dealerCost / (1 - input.minMarginPct / 100)
  let priced = roundUpToCharmPrice(raw)
  if (input.listPrice != null && Number.isFinite(input.listPrice) && input.listPrice > 0 && priced > input.listPrice) {
    priced = input.listPrice
  }
  return priced
}
