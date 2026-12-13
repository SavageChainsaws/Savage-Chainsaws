import { describe, it, expect } from 'vitest'
import { getInvoiceBalance, hasAtMostTwoDecimals, roundToCents } from './billing'

describe('roundToCents', () => {
  it('cleans up floating-point noise from repeated arithmetic', () => {
    expect(roundToCents(10.1 + 0.2)).toBe(10.3)
    expect(roundToCents(0.1 + 0.2)).toBe(0.3)
  })

  it('rounds to the nearest cent, not just truncates', () => {
    expect(roundToCents(10.005)).toBe(10.01)
    expect(roundToCents(10.004)).toBe(10)
  })
})

describe('hasAtMostTwoDecimals', () => {
  it('accepts whole numbers and exact cents', () => {
    expect(hasAtMostTwoDecimals(10)).toBe(true)
    expect(hasAtMostTwoDecimals(10.5)).toBe(true)
    expect(hasAtMostTwoDecimals(10.99)).toBe(true)
  })

  it('rejects a third decimal place', () => {
    expect(hasAtMostTwoDecimals(10.999)).toBe(false)
    expect(hasAtMostTwoDecimals(10.001)).toBe(false)
  })

  it('tolerates the floating-point noise a legitimate 2-decimal value can carry', () => {
    // 19.99 * 2 is 39.980000000000004 in IEEE754 - a naive check would
    // wrongly reject this as "more than 2 decimals".
    expect(hasAtMostTwoDecimals(19.99 * 2)).toBe(true)
  })
})

describe('getInvoiceBalance', () => {
  it('is the full amount when there are no payments', () => {
    expect(getInvoiceBalance(500, [])).toBe(500)
  })

  it('subtracts every payment', () => {
    expect(getInvoiceBalance(500, [{ amount: 200 }, { amount: 100 }])).toBe(200)
  })

  it('can go negative on an overpayment - callers that need a floor must clamp it themselves', () => {
    expect(getInvoiceBalance(100, [{ amount: 150 }])).toBe(-50)
  })

  it('rounds the result to the cent despite floating-point noise in the inputs', () => {
    expect(getInvoiceBalance(1883.52, [{ amount: 319.14 }, { amount: 319.14 }, { amount: 200 }, { amount: 400 }])).toBe(645.24)
  })

  it('treats a non-numeric/missing amount as 0 rather than throwing', () => {
    expect(getInvoiceBalance(NaN, [{ amount: 50 }])).toBe(-50)
  })

  // The exact bug this was added to prevent: SC-0014..SC-0043 (and every
  // other invoice paid before invoice_payments existed) have paid_at set
  // but ZERO invoice_payments rows - without this short-circuit, their
  // balance would compute as the full original amount, making a paid
  // invoice look like it's still owed in full everywhere this function
  // feeds a dashboard, a payment link, or an email.
  it('returns 0 when paidAt is set, even with no payments on file at all', () => {
    expect(getInvoiceBalance(1090.12, [], '2026-11-01T00:00:00.000Z')).toBe(0)
  })

  it('returns 0 when paidAt is set, regardless of what payments WOULD otherwise compute to', () => {
    expect(getInvoiceBalance(500, [{ amount: 100 }], '2026-11-01T00:00:00.000Z')).toBe(0)
  })

  it('still computes the real balance when paidAt is null/undefined/omitted', () => {
    expect(getInvoiceBalance(500, [{ amount: 100 }], null)).toBe(400)
    expect(getInvoiceBalance(500, [{ amount: 100 }], undefined)).toBe(400)
    expect(getInvoiceBalance(500, [{ amount: 100 }])).toBe(400)
  })
})
