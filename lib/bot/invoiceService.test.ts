import { describe, it, expect } from 'vitest'
import { validateAndBuildLineItems, isReservedLineDescription, MAX_LINE_ITEMS, MAX_LINE_ITEM_DESCRIPTION_LENGTH } from './invoiceService'

describe('isReservedLineDescription', () => {
  it('matches every description the system generates for tax/fee/discount lines', () => {
    expect(isReservedLineDescription('FL Sales Tax (6.5%)')).toBe(true)
    expect(isReservedLineDescription('Card Processing Fee (3%)')).toBe(true)
    expect(isReservedLineDescription('Referral Discount (10%)')).toBe(true)
    expect(isReservedLineDescription('Priority Fee')).toBe(true)
  })

  it('does not flag an ordinary line item that happens to share a word', () => {
    expect(isReservedLineDescription('Replacement Priority Mail Shipping Fee')).toBe(false)
    expect(isReservedLineDescription('Oil filter (B&S)')).toBe(false)
  })
})

describe('validateAndBuildLineItems', () => {
  it('rejects an empty or non-array body', () => {
    expect(validateAndBuildLineItems([])).toMatchObject({ ok: false })
    expect(validateAndBuildLineItems(undefined)).toMatchObject({ ok: false })
    expect(validateAndBuildLineItems('not an array')).toMatchObject({ ok: false })
  })

  it('rejects a reserved line description - a bot must never fake a tax/fee/discount line', () => {
    const result = validateAndBuildLineItems([{ description: 'FL Sales Tax (6.5%)', unit_price: 10 }])
    expect(result).toMatchObject({ ok: false })
    if (!result.ok) expect(result.error).toMatch(/reserved/)
  })

  it('rejects a zero or negative unit_price', () => {
    expect(validateAndBuildLineItems([{ description: 'Oil filter', unit_price: 0 }])).toMatchObject({ ok: false })
    expect(validateAndBuildLineItems([{ description: 'Oil filter', unit_price: -5 }])).toMatchObject({ ok: false })
  })

  it('rejects a unit_price or qty with more than 2 decimal places', () => {
    expect(validateAndBuildLineItems([{ description: 'Oil filter', unit_price: 10.999 }])).toMatchObject({ ok: false })
    expect(validateAndBuildLineItems([{ description: 'Labor', unit_price: 50, qty: 2.555 }])).toMatchObject({ ok: false })
  })

  it('rejects a zero or negative qty', () => {
    expect(validateAndBuildLineItems([{ description: 'Labor', unit_price: 50, qty: 0 }])).toMatchObject({ ok: false })
    expect(validateAndBuildLineItems([{ description: 'Labor', unit_price: 50, qty: -1 }])).toMatchObject({ ok: false })
  })

  it('allows a fractional qty (e.g. 2.5 hours of labor) WITHOUT flooring it', () => {
    const result = validateAndBuildLineItems([{ description: 'Labor', unit_price: 100, qty: 2.5 }])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.items[0].amount).toBe(250)
      expect(result.items[0].description).toBe('Labor x2.5')
    }
  })

  it('defaults qty to 1 and omits the "x1" suffix when qty is omitted', () => {
    const result = validateAndBuildLineItems([{ description: 'Oil filter', unit_price: 12.5 }])
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.items[0]).toEqual({ description: 'Oil filter', amount: 12.5 })
    }
  })

  it('rejects a description over the length cap', () => {
    const tooLong = 'x'.repeat(MAX_LINE_ITEM_DESCRIPTION_LENGTH + 1)
    expect(validateAndBuildLineItems([{ description: tooLong, unit_price: 10 }])).toMatchObject({ ok: false })
  })

  it('rejects more than MAX_LINE_ITEMS lines', () => {
    const items = Array.from({ length: MAX_LINE_ITEMS + 1 }, (_, i) => ({ description: `Item ${i}`, unit_price: 1 }))
    expect(validateAndBuildLineItems(items)).toMatchObject({ ok: false })
  })

  it('accepts exactly MAX_LINE_ITEMS lines', () => {
    const items = Array.from({ length: MAX_LINE_ITEMS }, (_, i) => ({ description: `Item ${i}`, unit_price: 1 }))
    const result = validateAndBuildLineItems(items)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.items).toHaveLength(MAX_LINE_ITEMS)
  })

  it('rejects a missing/blank description', () => {
    expect(validateAndBuildLineItems([{ description: '  ', unit_price: 10 }])).toMatchObject({ ok: false })
  })
})
