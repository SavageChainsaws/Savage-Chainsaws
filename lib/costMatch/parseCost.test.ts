import { describe, expect, it } from 'vitest'
import { parseCost } from './loadCostMatch'

describe('parseCost', () => {
  it('accepts plain dollar amounts', () => {
    expect(parseCost('32.69')).toBe(32.69)
    expect(parseCost('$1,234.5')).toBe(1234.5)
    expect(parseCost(' 8 ')).toBe(8)
    expect(parseCost('0')).toBe(0)
  })
  it('rejects anything else', () => {
    for (const bad of ['', 'abc', '-1', '1.234', '100000', '1e3', null, undefined, 5]) {
      expect(parseCost(bad as unknown)).toBeNull()
    }
  })
})
