import { describe, it, expect } from 'vitest'
import {
  PRICE_UPON_REQUEST,
  QUOTE_ON_REQUEST,
  QUOTED_ON_REQUEST_SUBTOTAL,
  formatCatalogItemPrice,
  formatOrderLineTotal,
  formatOrderSubtotal,
  hasQuotedItems,
  isQuoteOnRequestPrice,
  pricedSubtotal,
} from './pricing'

describe('isQuoteOnRequestPrice', () => {
  it('treats price === 0 and any non-positive price as quote-on-request', () => {
    expect(isQuoteOnRequestPrice(0)).toBe(true)
    expect(isQuoteOnRequestPrice(-1)).toBe(true)
    expect(isQuoteOnRequestPrice(0.01)).toBe(false)
    expect(isQuoteOnRequestPrice(24.99)).toBe(false)
  })
})

describe('formatCatalogItemPrice', () => {
  it('never formats a price === 0 item as $0.00', () => {
    expect(formatCatalogItemPrice(0)).not.toBe('$0.00')
    expect(formatCatalogItemPrice(0, null)).not.toContain('$0.00')
    expect(formatCatalogItemPrice(0, '')).not.toContain('$0.00')
  })

  it('shows the item notes when a quote-on-request item has them', () => {
    expect(formatCatalogItemPrice(0, 'Prices and quantities upon request.')).toBe(
      'Prices and quantities upon request.'
    )
  })

  it('falls back to "Price upon request" when notes are empty', () => {
    expect(formatCatalogItemPrice(0)).toBe(PRICE_UPON_REQUEST)
    expect(formatCatalogItemPrice(0, null)).toBe(PRICE_UPON_REQUEST)
    expect(formatCatalogItemPrice(0, '   ')).toBe(PRICE_UPON_REQUEST)
  })

  it('keeps priced items as a dollar amount', () => {
    expect(formatCatalogItemPrice(24.99)).toBe('$24.99')
    expect(formatCatalogItemPrice(9.5, 'ignored notes')).toBe('$9.50')
  })
})

describe('formatOrderLineTotal', () => {
  it('shows "Quote on request" for a price === 0 line instead of $0.00', () => {
    expect(formatOrderLineTotal(0, 3)).toBe(QUOTE_ON_REQUEST)
    expect(formatOrderLineTotal(0, 3)).not.toBe('$0.00')
  })

  it('keeps priced line totals as qty times unit price', () => {
    expect(formatOrderLineTotal(24.99, 2)).toBe('$49.98')
  })
})

describe('pricedSubtotal', () => {
  it('excludes price === 0 items from the numeric dollar subtotal', () => {
    const lines = [
      { price: 24.99, qty: 2 },
      { price: 0, qty: 4 },
      { price: 9.5, qty: 1 },
    ]
    expect(pricedSubtotal(lines)).toBeCloseTo(59.48)
    expect(hasQuotedItems(lines)).toBe(true)
  })

  it('returns 0 when every selected item is quote-on-request', () => {
    expect(pricedSubtotal([{ price: 0, qty: 2 }, { price: 0, qty: 1 }])).toBe(0)
  })

  it('matches the previous qty * price sum when every item is priced', () => {
    expect(pricedSubtotal([{ price: 24.99, qty: 2 }, { price: 9.5, qty: 1 }])).toBeCloseTo(59.48)
  })
})

describe('formatOrderSubtotal', () => {
  it('keeps a priced-only cart as a plain dollar amount', () => {
    expect(formatOrderSubtotal([{ price: 24.99, qty: 2 }])).toBe('$49.98')
  })

  it('appends (+ quoted items) when the cart mixes priced and quote-on-request lines', () => {
    expect(
      formatOrderSubtotal([
        { price: 24.99, qty: 2 },
        { price: 0, qty: 1 },
      ])
    ).toBe('$49.98 (+ quoted items)')
  })

  it('shows "Quoted on request" when only quote-on-request items are selected', () => {
    expect(formatOrderSubtotal([{ price: 0, qty: 2 }])).toBe(QUOTED_ON_REQUEST_SUBTOTAL)
    expect(formatOrderSubtotal([{ price: 0, qty: 2 }])).not.toContain('$0.00')
  })
})
