import { describe, it, expect } from 'vitest'
import { isSafeOrderReturnPath } from './returnPath'

describe('isSafeOrderReturnPath', () => {
  it('allows the authenticated order landing page and a customer order-link path', () => {
    expect(isSafeOrderReturnPath('/order')).toBe(true)
    expect(isSafeOrderReturnPath('/order/deangelos-7k3m9q4x')).toBe(true)
  })

  it('rejects login, nested paths, query strings, and off-site values', () => {
    expect(isSafeOrderReturnPath('/order/login')).toBe(false)
    expect(isSafeOrderReturnPath('/order/foo/bar')).toBe(false)
    expect(isSafeOrderReturnPath('/order/deangelos-7k3m9q4x?next=https://evil.example')).toBe(false)
    expect(isSafeOrderReturnPath('https://evil.example/order')).toBe(false)
    expect(isSafeOrderReturnPath('//evil.example')).toBe(false)
    expect(isSafeOrderReturnPath('/merch')).toBe(false)
    expect(isSafeOrderReturnPath('/order/../admin')).toBe(false)
    expect(isSafeOrderReturnPath(null)).toBe(false)
  })
})
