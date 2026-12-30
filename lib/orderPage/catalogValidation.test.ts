import { describe, it, expect } from 'vitest'
import {
  isValidSku,
  isValidPrice,
  isValidName,
  validateCatalogItemInput,
  validateCustomerCatalogItemInput,
  MAX_CATALOG_ITEMS_PER_REQUEST,
  MAX_CUSTOMER_CATALOG_ITEMS_PER_REQUEST,
} from './catalogValidation'

describe('isValidSku', () => {
  it('accepts letters, digits and dashes', () => {
    expect(isValidSku('CR-001')).toBe(true)
    expect(isValidSku('CH001')).toBe(true)
  })
  it('rejects spaces, underscores, and over-length skus', () => {
    expect(isValidSku('CR 001')).toBe(false)
    expect(isValidSku('CR_001')).toBe(false)
    expect(isValidSku('A'.repeat(41))).toBe(false)
    expect(isValidSku('')).toBe(false)
  })
})

describe('isValidPrice', () => {
  it('accepts non-negative numbers with at most 2 decimals, within the first-load range', () => {
    expect(isValidPrice(3.85)).toBe(true)
    expect(isValidPrice(979.0)).toBe(true)
    expect(isValidPrice(0)).toBe(true)
    expect(isValidPrice(24.99)).toBe(true)
  })
  it('rejects negative numbers and more than 2 decimal places (reject, never round)', () => {
    expect(isValidPrice(-1)).toBe(false)
    expect(isValidPrice(10.999)).toBe(false)
    expect(isValidPrice('24.99')).toBe(false)
  })
})

describe('isValidName', () => {
  it('accepts up to 200 characters, rejects empty or over-length', () => {
    expect(isValidName('3/8 .050 114DL chain')).toBe(true)
    expect(isValidName('a'.repeat(200))).toBe(true)
    expect(isValidName('')).toBe(false)
    expect(isValidName('   ')).toBe(false)
    expect(isValidName('a'.repeat(201))).toBe(false)
  })
})

describe('validateCatalogItemInput', () => {
  it('accepts a minimal valid item', () => {
    const result = validateCatalogItemInput({ sku: 'CR-001', name: 'Climbing rope', category: 'rope-climbing' })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.item.sku).toBe('CR-001')
      expect(result.item.active).toBe(true) // default
      expect(result.item.assign).toEqual([])
    }
  })

  it('accepts the "Strength: not published, verify before use" exact wording verbatim', () => {
    const result = validateCatalogItemInput({
      sku: 'CR-002',
      name: 'Climbing rope',
      category: 'rope-climbing',
      specs: 'Strength: not published, verify before use',
    })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.item.specs).toBe('Strength: not published, verify before use')
  })

  it('accepts a discontinued item sent with active: false', () => {
    const result = validateCatalogItemInput({ sku: 'CR-003', name: 'Old rope', category: 'rope-climbing', active: false })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.item.active).toBe(false)
  })

  it('rejects a missing or malformed sku', () => {
    expect(validateCatalogItemInput({ name: 'X', category: 'rope-climbing' }).ok).toBe(false)
    expect(validateCatalogItemInput({ sku: 'bad sku', name: 'X', category: 'rope-climbing' }).ok).toBe(false)
  })

  it('rejects a missing category', () => {
    expect(validateCatalogItemInput({ sku: 'CR-001', name: 'X' }).ok).toBe(false)
  })

  it('rejects an unknown field', () => {
    const result = validateCatalogItemInput({ sku: 'CR-001', name: 'X', category: 'rope-climbing', foo: 'bar' })
    expect(result.ok).toBe(false)
  })

  it('accepts an optional retail_price on the master item', () => {
    const result = validateCatalogItemInput({ sku: 'CR-001', name: 'X', category: 'rope-climbing', retail_price: 24.99 })
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.item.retailPrice).toBe(24.99)
  })

  it('rejects a retail_price with more than 2 decimal places', () => {
    const result = validateCatalogItemInput({ sku: 'CR-001', name: 'X', category: 'rope-climbing', retail_price: 10.999 })
    expect(result.ok).toBe(false)
  })

  it.each(['cost', 'dealer_cost', 'dealerCost', 'margin', 'supplier_sku', 'supplierPartNumber'])(
    'rejects a forbidden field name: %s',
    (field) => {
      const result = validateCatalogItemInput({ sku: 'CR-001', name: 'X', category: 'rope-climbing', [field]: 1 })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/not allowed/)
    }
  )

  it('validates nested assign entries and rejects a bad price inside one', () => {
    const good = validateCatalogItemInput({
      sku: 'CR-001',
      name: 'X',
      category: 'rope-climbing',
      assign: [{ customer_id: 'abc', price: 24.99 }],
    })
    expect(good.ok).toBe(true)
    if (good.ok) expect(good.item.assign).toEqual([{ customerId: 'abc', price: 24.99, active: true }])

    const bad = validateCatalogItemInput({
      sku: 'CR-001',
      name: 'X',
      category: 'rope-climbing',
      assign: [{ customer_id: 'abc', price: 10.999 }],
    })
    expect(bad.ok).toBe(false)
  })

  it('rejects a forbidden field name nested inside an assign entry', () => {
    const result = validateCatalogItemInput({
      sku: 'CR-001',
      name: 'X',
      category: 'rope-climbing',
      assign: [{ customer_id: 'abc', price: 1, dealer_cost: 1 }],
    })
    expect(result.ok).toBe(false)
  })

  it('rejects sort_order that is not an integer', () => {
    const result = validateCatalogItemInput({ sku: 'CR-001', name: 'X', category: 'rope-climbing', sort_order: 1.5 })
    expect(result.ok).toBe(false)
  })
})

describe('validateCustomerCatalogItemInput', () => {
  it('accepts a minimal valid entry', () => {
    const result = validateCustomerCatalogItemInput({ sku: 'CH-001', price: 24.99 })
    expect(result.ok).toBe(true)
  })

  it('rejects an unknown field and a forbidden field', () => {
    expect(validateCustomerCatalogItemInput({ sku: 'CH-001', price: 1, foo: 1 }).ok).toBe(false)
    expect(validateCustomerCatalogItemInput({ sku: 'CH-001', price: 1, margin: 1 }).ok).toBe(false)
  })

  it('rejects a bad sku or bad price', () => {
    expect(validateCustomerCatalogItemInput({ sku: 'bad sku', price: 1 }).ok).toBe(false)
    expect(validateCustomerCatalogItemInput({ sku: 'CH-001', price: -1 }).ok).toBe(false)
  })
})

describe('batch size limits match the spec', () => {
  it('catalog-items max is 200, customer-catalog-items max is 500', () => {
    expect(MAX_CATALOG_ITEMS_PER_REQUEST).toBe(200)
    expect(MAX_CUSTOMER_CATALOG_ITEMS_PER_REQUEST).toBe(500)
  })
})
