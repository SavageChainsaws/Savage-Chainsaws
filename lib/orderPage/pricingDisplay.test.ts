import { describe, it, expect } from 'vitest'
import {
  formatCostPrice,
  formatMargin,
  formatRetailPrice,
  isQuoteOnRequest,
  marginAmount,
  marginPercent,
} from './pricingDisplay'

describe('pricingDisplay', () => {
  it('treats missing or non-positive retail as quote-on-request', () => {
    expect(isQuoteOnRequest(null)).toBe(true)
    expect(isQuoteOnRequest(undefined)).toBe(true)
    expect(isQuoteOnRequest(0)).toBe(true)
    expect(isQuoteOnRequest(-1)).toBe(true)
    expect(isQuoteOnRequest(13.2)).toBe(false)
    expect(formatRetailPrice(0)).toBe('Quote on request')
    expect(formatRetailPrice(13.2)).toBe('$13.20')
  })

  it('labels missing cost without inventing a number', () => {
    expect(formatCostPrice(null)).toBe('Cost not on file')
    expect(formatCostPrice(undefined)).toBe('Cost not on file')
    expect(formatCostPrice(8.5)).toBe('$8.50')
  })

  it('computes margin only when both retail and cost are present', () => {
    expect(marginAmount(20, 12)).toBe(8)
    expect(marginPercent(20, 12)).toBe(40)
    expect(formatMargin(20, 12)).toBe('$8.00 (40%)')
    expect(formatMargin(20, null)).toBe('—')
    expect(formatMargin(0, 5)).toBe('—')
  })
})
