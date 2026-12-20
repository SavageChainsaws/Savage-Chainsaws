// Customer-facing catalog prices of 0 (or less) mean "quote on request",
// not a free item. Every order-page surface that would otherwise print
// `$0.00` goes through these helpers so the wording stays consistent.

export const PRICE_UPON_REQUEST = 'Price upon request'
export const QUOTE_ON_REQUEST = 'Quote on request'
export const QUOTED_ON_REQUEST_SUBTOTAL = 'Quoted on request'

export type PricedLine = {
  price: number
  qty: number
}

export function isQuoteOnRequestPrice(price: number): boolean {
  return !(price > 0)
}

export function formatCatalogItemPrice(price: number, notes?: string | null): string {
  if (!isQuoteOnRequestPrice(price)) return `$${price.toFixed(2)}`
  const trimmed = typeof notes === 'string' ? notes.trim() : ''
  return trimmed || PRICE_UPON_REQUEST
}

export function formatOrderLineTotal(price: number, qty: number): string {
  if (isQuoteOnRequestPrice(price)) return QUOTE_ON_REQUEST
  return `$${(price * qty).toFixed(2)}`
}

export function pricedSubtotal(lines: PricedLine[]): number {
  return lines.reduce((sum, line) => {
    if (isQuoteOnRequestPrice(line.price)) return sum
    return sum + line.price * line.qty
  }, 0)
}

export function hasQuotedItems(lines: PricedLine[]): boolean {
  return lines.some((line) => isQuoteOnRequestPrice(line.price))
}

export function hasPricedItems(lines: PricedLine[]): boolean {
  return lines.some((line) => !isQuoteOnRequestPrice(line.price))
}

// Priced-only carts keep the existing `$X.XX` amount. Mixed carts append
// `(+ quoted items)` so the dollar figure is clearly only the priced
// lines. Quote-only carts have no numeric subtotal at all.
export function formatOrderSubtotal(lines: PricedLine[]): string {
  if (lines.length === 0) return '$0.00'
  const quoted = hasQuotedItems(lines)
  const priced = hasPricedItems(lines)
  if (quoted && !priced) return QUOTED_ON_REQUEST_SUBTOTAL
  const amount = `$${pricedSubtotal(lines).toFixed(2)}`
  if (quoted && priced) return `${amount} (+ quoted items)`
  return amount
}
