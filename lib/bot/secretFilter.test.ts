import { describe, it, expect } from 'vitest'
import { checkForSecrets, findSecretInAny } from './secretFilter'

describe('checkForSecrets - positive cases', () => {
  it('flags an Authorization: Bearer header', () => {
    expect(checkForSecrets('Authorization: Bearer abc123def456').found).toBe(true)
  })
  it('flags a bare bearer token', () => {
    expect(checkForSecrets('just send bearer abcdefghij1234567890').found).toBe(true)
  })
  it('flags a Stripe live secret key', () => {
    expect(checkForSecrets('here is sk_live_abcdefghij1234567890').found).toBe(true)
  })
  it('flags a Stripe restricted key', () => {
    expect(checkForSecrets('rk_test_abcdefghij1234567890').found).toBe(true)
  })
  it('flags a JWT-shaped string', () => {
    expect(checkForSecrets('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk').found).toBe(true)
  })
  it('flags a Supabase-shaped secret key', () => {
    expect(checkForSecrets('sb_secret_abcdefghij1234567890').found).toBe(true)
  })
  it('flags this app\'s own bot token shapes', () => {
    expect(checkForSecrets('appbot_abcdefghij1234567890').found).toBe(true)
    expect(checkForSecrets('stem_abcdefghij1234567890').found).toBe(true)
  })
  it('flags a BOT_API_KEY reference with a value', () => {
    expect(checkForSecrets('BOT_API_KEY=supersecretvalue').found).toBe(true)
  })
  it('flags a private key block', () => {
    expect(checkForSecrets('-----BEGIN RSA PRIVATE KEY-----\nMIIB...').found).toBe(true)
  })
  it('flags an SSN-shaped number', () => {
    expect(checkForSecrets('My SSN is 123-45-6789').found).toBe(true)
  })
  it('flags a real (Luhn-valid) card number', () => {
    // 4111111111111111 is the standard Luhn-valid Visa test number.
    expect(checkForSecrets('card on file: 4111 1111 1111 1111').found).toBe(true)
  })
})

describe('checkForSecrets - negative cases (must not false-positive on ordinary app text)', () => {
  it('does not flag an ordinary request', () => {
    expect(checkForSecrets('Please add a Materials Subtotal row under the Parts table.').found).toBe(false)
  })
  it('does not flag an invoice number', () => {
    expect(checkForSecrets('Invoice SC-0068 needs the amount corrected.').found).toBe(false)
  })
  it('does not flag a phone number', () => {
    expect(checkForSecrets('Customer phone is 6893405327').found).toBe(false)
  })
  it('does not flag a long but Luhn-invalid digit run', () => {
    expect(checkForSecrets('reference number 1234567890123456').found).toBe(false)
  })
  it('does not flag a markdown link to a real PR', () => {
    expect(checkForSecrets('See [the PR](https://github.com/SavageChainsaws/Savage-Chainsaws/pull/140) for details.').found).toBe(false)
  })
})

describe('findSecretInAny', () => {
  it('checks every field and returns the first match', () => {
    const result = findSecretInAny('a clean title', 'body with sk_live_abcdefghij1234567890')
    expect(result.found).toBe(true)
  })
  it('skips null/empty fields', () => {
    expect(findSecretInAny(null, undefined, '', 'all clean').found).toBe(false)
  })
})
