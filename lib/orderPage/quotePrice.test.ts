import { describe, it, expect } from 'vitest'
import {
  formatCatalogPrice,
  isQuoteOnRequestPrice,
  pricedLineTotal,
  quoteOnRequestLabel,
  QUOTE_ON_REQUEST_FALLBACK,
} from './quotePrice'

describe('quote-on-request pricing', () => {
  it('treats null, undefined, NaN and zero as quote-on-request', () => {
    expect(isQuoteOnRequestPrice(null)).toBe(true)
    expect(isQuoteOnRequestPrice(undefined)).toBe(true)
    expect(isQuoteOnRequestPrice(0)).toBe(true)
    expect(isQuoteOnRequestPrice(Number.NaN)).toBe(true)
    expect(isQuoteOnRequestPrice(0.49)).toBe(false)
  })

  it('never formats a quote-on-request item as $0.00', () => {
    expect(formatCatalogPrice(0, 'Prices and quantities upon request.')).toBe('Prices and quantities upon request.')
    expect(formatCatalogPrice(0, null)).toBe(QUOTE_ON_REQUEST_FALLBACK)
    expect(formatCatalogPrice(null, '  ')).toBe(QUOTE_ON_REQUEST_FALLBACK)
    expect(formatCatalogPrice(0, null)).not.toMatch(/\$0/)
  })

  it('formats a real retail price as currency', () => {
    expect(formatCatalogPrice(24.99, null)).toBe('$24.99')
  })

  it('keeps quote-on-request lines out of numeric totals', () => {
    expect(pricedLineTotal(0, 3)).toBe(0)
    expect(pricedLineTotal(null, 2)).toBe(0)
    expect(pricedLineTotal(4.5, 2)).toBe(9)
  })

  it('prefers item notes over the fallback label', () => {
    expect(quoteOnRequestLabel('Call for drum pricing')).toBe('Call for drum pricing')
    expect(quoteOnRequestLabel(null)).toBe(QUOTE_ON_REQUEST_FALLBACK)
  })
})
