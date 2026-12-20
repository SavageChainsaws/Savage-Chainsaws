import { describe, it, expect } from 'vitest'
import {
  computeCustomerItemPrice,
  isOemCatalogItem,
  roundUpToCharmPrice,
} from './marginPricing'

const base = {
  catalogPrice: 24.99,
  dealerCost: 10,
  listPrice: 29.99,
  minMarginPct: 40,
  categorySlug: 'rope-climbing',
  name: 'Climbing rope',
}

describe('roundUpToCharmPrice', () => {
  it('keeps a value that already ends in .99', () => {
    expect(roundUpToCharmPrice(10.99)).toBe(10.99)
    expect(roundUpToCharmPrice(0.99)).toBe(0.99)
  })

  it('rounds a whole-dollar amount up to that dollar\'s .99, never down', () => {
    expect(roundUpToCharmPrice(10)).toBe(10.99)
    expect(roundUpToCharmPrice(11)).toBe(11.99)
  })

  it('rounds a mid-dollar amount up to the next .99', () => {
    expect(roundUpToCharmPrice(10.5)).toBe(10.99)
    expect(roundUpToCharmPrice(10.01)).toBe(10.99)
    expect(roundUpToCharmPrice(16.666)).toBe(16.99)
  })
})

describe('computeCustomerItemPrice', () => {
  it('prices a non-OEM item at cost / (1 - margin), rounded up to .99', () => {
    // 10 / (1 - 0.40) = 16.666... -> 16.99
    expect(computeCustomerItemPrice(base)).toBe(16.99)
  })

  it('caps the margin price at published list price when list is lower', () => {
    expect(computeCustomerItemPrice({ ...base, listPrice: 15.5 })).toBe(15.5)
  })

  it('does not cap when list price is missing or higher than the margin price', () => {
    expect(computeCustomerItemPrice({ ...base, listPrice: null })).toBe(16.99)
    expect(computeCustomerItemPrice({ ...base, listPrice: 40 })).toBe(16.99)
  })

  it('falls back to the default catalog price when dealer cost is missing', () => {
    expect(computeCustomerItemPrice({ ...base, dealerCost: null })).toBe(24.99)
    expect(computeCustomerItemPrice({ ...base, dealerCost: 0 })).toBe(24.99)
  })

  it('leaves quote-on-request items untouched', () => {
    expect(computeCustomerItemPrice({ ...base, catalogPrice: 0 })).toBe(0)
    expect(computeCustomerItemPrice({ ...base, catalogPrice: null })).toBe(0)
  })

  it('leaves full-retail categories such as Mower Blades untouched', () => {
    expect(computeCustomerItemPrice({ ...base, categorySlug: 'mower-blades', catalogPrice: 32.99 })).toBe(32.99)
  })

  it('leaves OEM items untouched', () => {
    expect(computeCustomerItemPrice({ ...base, name: 'OEM air filter', catalogPrice: 12.5 })).toBe(12.5)
    expect(isOemCatalogItem({ name: 'Air Filter, STIHL MS 250' })).toBe(false)
    expect(isOemCatalogItem({ name: 'OEM guide bar' })).toBe(true)
  })

  it('respects an explicit per-customer price override', () => {
    expect(computeCustomerItemPrice({ ...base, priceOverride: true, catalogPrice: 18 })).toBe(18)
  })

  it('keeps the catalog price when no minimum margin is set', () => {
    expect(computeCustomerItemPrice({ ...base, minMarginPct: null })).toBe(24.99)
  })

  it('never returns cost, list, or margin fields - only a number', () => {
    const priced = computeCustomerItemPrice(base)
    expect(typeof priced).toBe('number')
    expect(JSON.stringify({ price: priced }).toLowerCase()).not.toMatch(/cost|dealer|margin|list_price/)
  })
})
