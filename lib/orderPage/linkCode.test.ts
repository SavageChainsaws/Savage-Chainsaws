import { describe, it, expect } from 'vitest'
import {
  generateLinkCode,
  isWellFormedLinkCode,
  isValidSlugFormat,
  isReservedSlug,
  suggestSlugFromName,
  parseOrderPagePath,
  buildOrderPageUrl,
} from './linkCode'

describe('generateLinkCode', () => {
  it('generates an 8-character lowercase base32 code', () => {
    const code = generateLinkCode()
    expect(code).toHaveLength(8)
    expect(isWellFormedLinkCode(code)).toBe(true)
  })

  it('never contains visually ambiguous letters (i, l, o, u)', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateLinkCode()
      expect(code).not.toMatch(/[ilou]/)
    }
  })

  it('is practically unique across many generations', () => {
    const codes = new Set(Array.from({ length: 2000 }, () => generateLinkCode()))
    expect(codes.size).toBe(2000)
  })
})

describe('isWellFormedLinkCode', () => {
  it('rejects codes shorter than 8 chars, uppercase, or with disallowed letters', () => {
    expect(isWellFormedLinkCode('abc12345')).toBe(true)
    expect(isWellFormedLinkCode('abc1234')).toBe(false) // too short
    expect(isWellFormedLinkCode('ABC12345')).toBe(false) // uppercase
    expect(isWellFormedLinkCode('abc1234i')).toBe(false) // contains "i"
  })
})

describe('isValidSlugFormat', () => {
  it('accepts lowercase letters, digits and hyphens', () => {
    expect(isValidSlugFormat('deangelos')).toBe(true)
    expect(isValidSlugFormat('reliable-lawn')).toBe(true)
    expect(isValidSlugFormat('customer-42')).toBe(true)
  })

  it('rejects uppercase, spaces, leading/trailing hyphens, and double hyphens', () => {
    expect(isValidSlugFormat('DeAngelos')).toBe(false)
    expect(isValidSlugFormat('de angelos')).toBe(false)
    expect(isValidSlugFormat('-deangelos')).toBe(false)
    expect(isValidSlugFormat('deangelos-')).toBe(false)
    expect(isValidSlugFormat('de--angelos')).toBe(false)
  })

  it('rejects reserved words', () => {
    for (const reserved of ['login', 'admin', 'api', 'catalog']) {
      expect(isValidSlugFormat(reserved)).toBe(false)
      expect(isReservedSlug(reserved)).toBe(true)
    }
  })

  it('rejects slugs that are too short', () => {
    expect(isValidSlugFormat('a')).toBe(false)
  })
})

describe('suggestSlugFromName', () => {
  it("DeAngelo's Land Service -> deangelos-land-service", () => {
    expect(suggestSlugFromName("DeAngelo's Land Service")).toBe('deangelos-land-service')
  })

  it('Reliable Lawn Services -> reliable-lawn-services', () => {
    expect(suggestSlugFromName('Reliable Lawn Services')).toBe('reliable-lawn-services')
  })

  it('collapses punctuation and extra spaces into single hyphens', () => {
    expect(suggestSlugFromName('  Sunbelt   Rentals, Inc.  ')).toBe('sunbelt-rentals-inc')
  })
})

describe('parseOrderPagePath - splits on the LAST hyphen only', () => {
  it('parses the headline example', () => {
    expect(parseOrderPagePath('deangelos-7k3m9q4x')).toEqual({ slugPart: 'deangelos', code: '7k3m9q4x' })
  })

  it('a hyphenated slug keeps the code intact (last hyphen wins)', () => {
    expect(parseOrderPagePath('reliable-lawn-7k3m9q4x')).toEqual({ slugPart: 'reliable-lawn', code: '7k3m9q4x' })
  })

  it('returns null with no hyphen at all', () => {
    expect(parseOrderPagePath('nohyphenhere')).toBeNull()
  })

  it('returns null when the hyphen is the last character', () => {
    expect(parseOrderPagePath('deangelos-')).toBeNull()
  })

  it('a stale slug with a valid-looking code still parses (authorization is the code lookup, not this function)', () => {
    // This function only splits the string; whether the code is still
    // valid/active is checked by the caller against order_page_links.
    expect(parseOrderPagePath('wrong-slug-7k3m9q4x')).toEqual({ slugPart: 'wrong-slug', code: '7k3m9q4x' })
  })
})

describe('buildOrderPageUrl', () => {
  it('builds the full absolute URL', () => {
    expect(buildOrderPageUrl('https://app.savagechainsaws.com', 'deangelos', '7k3m9q4x')).toBe(
      'https://app.savagechainsaws.com/order/deangelos-7k3m9q4x'
    )
  })

  it('strips a trailing slash on the base URL', () => {
    expect(buildOrderPageUrl('https://app.savagechainsaws.com/', 'deangelos', '7k3m9q4x')).toBe(
      'https://app.savagechainsaws.com/order/deangelos-7k3m9q4x'
    )
  })
})
