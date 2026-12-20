import { describe, it, expect } from 'vitest'
import { MERCH_ITEMS, buildShirtRequestMessage } from './catalog'

describe('MERCH_ITEMS', () => {
  it('lists shirts first as the live made-to-order item, then hats and scrench holders as coming soon', () => {
    expect(MERCH_ITEMS.map((item) => item.id)).toEqual(['shirts', 'hats', 'scrench-holders'])
    expect(MERCH_ITEMS[0]).toMatchObject({
      name: 'Savage Chainsaws Shirts',
      status: 'available',
      statusLabel: 'Available Now · Made to Order',
      orderable: true,
      priceLabel: 'Made to order — sizes & pricing on request',
    })
    expect(MERCH_ITEMS[1]).toMatchObject({
      name: 'Savage Chainsaws Hats',
      status: 'coming_soon',
      statusLabel: 'Coming Soon',
      orderable: false,
      ctaLabel: 'Coming Soon',
      priceLabel: null,
    })
    expect(MERCH_ITEMS[2]).toMatchObject({
      name: 'Custom Powder-Coated Scrench Holders (Belt Clip)',
      status: 'coming_soon',
      statusLabel: 'Coming Soon',
      orderable: false,
      ctaLabel: 'Coming Soon',
      priceLabel: null,
    })
  })

  it('never fabricates a dollar price', () => {
    for (const item of MERCH_ITEMS) {
      expect(item.priceLabel ?? '').not.toMatch(/\$\s*\d/)
      expect(item.description).not.toMatch(/\$\s*\d/)
    }
  })

  it('uses the existing brand logo as the placeholder visual', () => {
    for (const item of MERCH_ITEMS) {
      expect(item.imageSrc).toBe('/images/logo.png')
    }
  })
})

describe('buildShirtRequestMessage', () => {
  it('asks for sizes and pricing without inventing a price', () => {
    expect(buildShirtRequestMessage('')).toContain('Sizes and pricing on request')
    expect(buildShirtRequestMessage('')).not.toMatch(/\$\s*\d/)
  })

  it('appends the customer note when one is provided', () => {
    expect(buildShirtRequestMessage('  Large, black  ')).toContain('Large, black')
  })
})
