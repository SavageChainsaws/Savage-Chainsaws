export const QUOTE_ON_REQUEST_FALLBACK = 'Prices and quantities upon request.'

export const PUBLIC_RETAIL_CATALOG_URL = 'https://app.savagechainsaws.com/catalog'

export const PUBLIC_RETAIL_CALLOUT =
  'Standard retail pricing. Commercial & tree-service accounts with custom fleet pricing order through their dedicated customer link.'

// A missing or zero retail price is never shown as $0.00. Quote-on-request
// items keep their notes (or the standard fallback) and stay out of
// numeric subtotals.
export function isQuoteOnRequestPrice(price: number | null | undefined): boolean {
  return price == null || !Number.isFinite(price) || price <= 0
}

export function quoteOnRequestLabel(notes: string | null | undefined): string {
  const trimmed = typeof notes === 'string' ? notes.trim() : ''
  return trimmed || QUOTE_ON_REQUEST_FALLBACK
}

export function formatCatalogPrice(price: number | null | undefined, notes: string | null | undefined): string {
  if (isQuoteOnRequestPrice(price)) return quoteOnRequestLabel(notes)
  return `$${Number(price).toFixed(2)}`
}

export function pricedLineTotal(price: number | null | undefined, qty: number): number {
  if (isQuoteOnRequestPrice(price)) return 0
  return Number(price) * qty
}
