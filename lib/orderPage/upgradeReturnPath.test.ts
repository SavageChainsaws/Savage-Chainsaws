import { describe, it, expect } from 'vitest'
import { parseUpgradeReturnPath, upgradesHrefForReturnPath } from './upgradeReturnPath'

describe('parseUpgradeReturnPath', () => {
  it('accepts the authenticated order page and a well-formed order link', () => {
    expect(parseUpgradeReturnPath('/order')).toBe('/order')
    expect(parseUpgradeReturnPath('/order/deangelos-7k3m9q4x')).toBe('/order/deangelos-7k3m9q4x')
  })

  it('rejects open redirects and unrelated paths', () => {
    expect(parseUpgradeReturnPath('https://evil.example/order')).toBeNull()
    expect(parseUpgradeReturnPath('//evil.example')).toBeNull()
    expect(parseUpgradeReturnPath('/order/login')).toBeNull()
    expect(parseUpgradeReturnPath('/order/deangelos-7k3m9q4x/upgrades')).toBeNull()
    expect(parseUpgradeReturnPath('/upgrades')).toBeNull()
    expect(parseUpgradeReturnPath('/customer')).toBeNull()
    expect(parseUpgradeReturnPath('')).toBeNull()
  })
})

describe('upgradesHrefForReturnPath', () => {
  it('builds a standalone or return-aware upgrades URL', () => {
    expect(upgradesHrefForReturnPath(null)).toBe('/upgrades')
    expect(upgradesHrefForReturnPath('/order/deangelos-7k3m9q4x')).toBe('/upgrades?from=%2Forder%2Fdeangelos-7k3m9q4x')
  })
})
