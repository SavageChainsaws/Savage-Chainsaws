import { describe, it, expect } from 'vitest'
import {
  getCustomerUpgradeCatalog,
  resolveUpgradeRequestLine,
  customerUpgradeCatalogJsonHasForbiddenFields,
  upgradeIdFor,
  QUOTE_ON_REQUEST_DISCLAIMER,
  UPGRADE_CATEGORY_ORDER,
} from './chainsawUpgrades'

describe('getCustomerUpgradeCatalog', () => {
  const catalog = getCustomerUpgradeCatalog()

  it('loads STIHL and Echo makes, including the Universal / Multi-Model group', () => {
    expect(catalog.makes.map((m) => m.make)).toEqual(['STIHL', 'Echo'])
    const stihl = catalog.makes[0]
    const echo = catalog.makes[1]
    expect(stihl.models.filter((m) => m.model !== 'Universal / Multi-Model')).toHaveLength(72)
    expect(echo.models.filter((m) => m.model !== 'Universal / Multi-Model')).toHaveLength(11)
    expect(stihl.models.some((m) => m.model === 'Universal / Multi-Model')).toBe(true)
    expect(echo.models.some((m) => m.model === 'Universal / Multi-Model')).toBe(true)
    expect(stihl.models.some((m) => m.model === 'MS 261')).toBe(true)
    expect(echo.models.some((m) => m.model === 'CS-2511T')).toBe(true)
  })

  it('keeps the quoted-on-request disclaimer and never includes prices or supplier labels', () => {
    expect(catalog.disclaimer).toBe(QUOTE_ON_REQUEST_DISCLAIMER)
    expect(customerUpgradeCatalogJsonHasForbiddenFields(catalog)).toEqual([])
    const blob = JSON.stringify(catalog)
    expect(blob).not.toMatch(/\$\s*\d/)
    expect(blob.toLowerCase()).not.toContain('wholesale')
    expect(blob).not.toContain('westcoastsawwholesale.com')
    expect(blob.toLowerCase()).not.toContain('westcoast')
    expect(blob).not.toMatch(/\bWCS\b/)
  })

  it('returns compatible upgrades for a chosen model, with photos and specs', () => {
    const ms261 = catalog.makes[0].models.find((m) => m.model === 'MS 261')
    expect(ms261).toBeTruthy()
    expect(ms261!.upgrades.length).toBeGreaterThan(0)
    for (const item of ms261!.upgrades) {
      expect(item.id.startsWith('UPG-')).toBe(true)
      expect(item.title.length).toBeGreaterThan(0)
      expect(item.variantTitle.length).toBeGreaterThan(0)
      expect(item.imageUrl).toMatch(/^https:\/\//)
      expect(item.galleryImages.length).toBeGreaterThan(0)
      expect(item.summary || item.details.length).toBeTruthy()
    }
    const categories = [...new Set(ms261!.upgrades.map((u) => u.category))]
    const ranks = categories.map((c) => UPGRADE_CATEGORY_ORDER.indexOf(c as (typeof UPGRADE_CATEGORY_ORDER)[number]))
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
  })

  it('preserves Coming Soon and out-of-stock flags', () => {
    const items = catalog.makes.flatMap((make) => make.models.flatMap((model) => model.upgrades))
    expect(items.some((item) => item.comingSoon)).toBe(true)
    expect(items.some((item) => !item.available)).toBe(true)
  })
})

describe('resolveUpgradeRequestLine', () => {
  const catalog = getCustomerUpgradeCatalog()
  const ms261 = catalog.makes[0].models.find((m) => m.model === 'MS 261')!
  const item = ms261.upgrades[0]

  it('accepts a compatible make/model/id and rebuilds the stored name from the catalog', () => {
    const result = resolveUpgradeRequestLine({ id: item.id, make: 'STIHL', model: 'MS 261', qty: 2 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.line.sku).toBe(item.id)
    expect(result.line.qty).toBe(2)
    expect(result.line.name).toContain(item.title)
    expect(result.line.specs).toContain('STIHL MS 261')
  })

  it('rejects an upgrade that is not listed for the chosen model', () => {
    const result = resolveUpgradeRequestLine({ id: item.id, make: 'STIHL', model: 'not-a-real-model', qty: 1 })
    expect(result.ok).toBe(false)
  })

  it('builds a stable id from make and the original catalog title/variant', () => {
    expect(item.id.startsWith('UPG-')).toBe(true)
    expect(upgradeIdFor('STIHL', '3-Point Westcoast Saw® Felling Dogs', 'Stihl 026/028/260/261/270/271/300')).toMatch(/^UPG-/)
    expect(item.title.toLowerCase()).not.toContain('westcoast')
  })
})
