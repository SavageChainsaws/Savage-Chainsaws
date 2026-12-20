import { hasAtMostTwoDecimals } from '@/lib/billing'

export const MAX_CATALOG_ITEMS_PER_REQUEST = 200
export const MAX_CUSTOMER_CATALOG_ITEMS_PER_REQUEST = 500

export const SKU_PATTERN = /^[A-Za-z0-9-]{1,40}$/

// Belt-and-suspenders against ever storing what 4.2 of the spec forbids:
// no cost/dealer/margin/supplier field can reach these tables, even if a
// caller's payload includes one. Checked against every key in the raw
// item object, not just a fixed allowlist, so a differently-cased or
// prefixed attempt (e.g. "dealerCost", "supplier_sku") is still caught.
const FORBIDDEN_FIELD_PATTERN = /cost|dealer|margin|supplier/i

const CATALOG_ITEM_FIELDS = new Set([
  'sku',
  'name',
  'category',
  'subcategory',
  'specs',
  'notes',
  'active',
  'image_url',
  'sort_order',
  'retail_price',
  'assign',
])

const ASSIGN_FIELDS = new Set(['customer_id', 'price', 'active'])

const CUSTOMER_ITEM_FIELDS = new Set(['sku', 'price', 'active'])

export interface FieldCheckResult {
  ok: boolean
  error?: string
}

function checkForbiddenAndUnknownFields(raw: Record<string, unknown>, allowed: Set<string>): FieldCheckResult {
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_FIELD_PATTERN.test(key)) {
      return { ok: false, error: `field "${key}" is not allowed (cost/dealer/margin/supplier data is never stored here)` }
    }
    if (!allowed.has(key)) {
      return { ok: false, error: `unknown field "${key}"` }
    }
  }
  return { ok: true }
}

export function isValidSku(sku: unknown): sku is string {
  return typeof sku === 'string' && SKU_PATTERN.test(sku)
}

export function isValidPrice(price: unknown): price is number {
  return typeof price === 'number' && Number.isFinite(price) && price >= 0 && hasAtMostTwoDecimals(price)
}

export function isValidName(name: unknown): name is string {
  return typeof name === 'string' && name.trim().length > 0 && name.length <= 200
}

export interface NormalizedCatalogItem {
  sku: string
  name: string
  categorySlug: string
  subcategory: string | null
  specs: string | null
  notes: string | null
  active: boolean
  imageUrl: string | null
  sortOrder: number | null
  retailPrice: number | null | undefined
  assign: NormalizedAssign[]
}

export interface NormalizedAssign {
  customerId: string
  price: number
  active: boolean
}

export type ItemValidationResult =
  | { ok: true; item: NormalizedCatalogItem }
  | { ok: false; error: string }

// Pure validation for one entry of POST /api/bot/app/catalog-items's
// "items" array. The caller (the route) still has to check categorySlug
// against the real catalog_categories table and customer_id against real
// customers - this function only validates shape, so it has no DB access.
export function validateCatalogItemInput(raw: unknown): ItemValidationResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'item must be an object' }
  }
  const obj = raw as Record<string, unknown>
  const fieldCheck = checkForbiddenAndUnknownFields(obj, CATALOG_ITEM_FIELDS)
  if (!fieldCheck.ok) return { ok: false, error: fieldCheck.error! }

  if (!isValidSku(obj.sku)) return { ok: false, error: 'sku must be letters, digits and dashes, 1-40 characters' }
  if (!isValidName(obj.name)) return { ok: false, error: 'name is required and must be 200 characters or fewer' }
  if (typeof obj.category !== 'string' || obj.category.trim().length === 0) {
    return { ok: false, error: 'category is required' }
  }

  const subcategory = normalizeOptionalString(obj.subcategory, 'subcategory', 100)
  if (subcategory.error) return { ok: false, error: subcategory.error }
  const specs = normalizeOptionalString(obj.specs, 'specs', 300)
  if (specs.error) return { ok: false, error: specs.error }
  const notes = normalizeOptionalString(obj.notes, 'notes', 1000)
  if (notes.error) return { ok: false, error: notes.error }
  const imageUrl = normalizeOptionalString(obj.image_url, 'image_url', 2000)
  if (imageUrl.error) return { ok: false, error: imageUrl.error }

  if (obj.active !== undefined && typeof obj.active !== 'boolean') {
    return { ok: false, error: 'active must be a boolean' }
  }
  if (obj.sort_order !== undefined && obj.sort_order !== null && !Number.isInteger(obj.sort_order)) {
    return { ok: false, error: 'sort_order must be an integer' }
  }
  if (obj.retail_price !== undefined && obj.retail_price !== null && !isValidPrice(obj.retail_price)) {
    return { ok: false, error: 'retail_price must be a non-negative number with at most 2 decimal places' }
  }

  const assignRaw = obj.assign
  if (assignRaw !== undefined && !Array.isArray(assignRaw)) {
    return { ok: false, error: 'assign must be an array' }
  }
  const assign: NormalizedAssign[] = []
  for (const entry of (assignRaw as unknown[]) || []) {
    const result = validateAssignEntry(entry)
    if (!result.ok) return { ok: false, error: `assign: ${result.error}` }
    assign.push(result.assign)
  }

  return {
    ok: true,
    item: {
      sku: obj.sku as string,
      name: (obj.name as string).trim(),
      categorySlug: (obj.category as string).trim(),
      subcategory: subcategory.value,
      specs: specs.value,
      notes: notes.value,
      active: obj.active === undefined ? true : (obj.active as boolean),
      imageUrl: imageUrl.value,
      sortOrder: obj.sort_order === undefined ? null : (obj.sort_order as number | null),
      retailPrice: obj.retail_price === undefined ? undefined : (obj.retail_price as number | null),
      assign,
    },
  }
}

export type AssignValidationResult = { ok: true; assign: NormalizedAssign } | { ok: false; error: string }

function validateAssignEntry(raw: unknown): AssignValidationResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'entry must be an object' }
  }
  const obj = raw as Record<string, unknown>
  const fieldCheck = checkForbiddenAndUnknownFields(obj, ASSIGN_FIELDS)
  if (!fieldCheck.ok) return { ok: false, error: fieldCheck.error! }

  if (typeof obj.customer_id !== 'string' || obj.customer_id.trim().length === 0) {
    return { ok: false, error: 'customer_id is required' }
  }
  if (!isValidPrice(obj.price)) {
    return { ok: false, error: 'price must be a non-negative number with at most 2 decimal places' }
  }
  if (obj.active !== undefined && typeof obj.active !== 'boolean') {
    return { ok: false, error: 'active must be a boolean' }
  }

  return {
    ok: true,
    assign: {
      customerId: obj.customer_id as string,
      price: obj.price as number,
      active: obj.active === undefined ? true : (obj.active as boolean),
    },
  }
}

export interface NormalizedCustomerCatalogItem {
  sku: string
  price: number
  active: boolean
}

export type CustomerCatalogItemValidationResult =
  | { ok: true; item: NormalizedCustomerCatalogItem }
  | { ok: false; error: string }

// Pure validation for one entry of POST /api/bot/app/customer-catalog-items's
// "items" array (section 5). Existence of the sku in catalog_items is a DB
// check the route makes, not this function.
export function validateCustomerCatalogItemInput(raw: unknown): CustomerCatalogItemValidationResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'item must be an object' }
  }
  const obj = raw as Record<string, unknown>
  const fieldCheck = checkForbiddenAndUnknownFields(obj, CUSTOMER_ITEM_FIELDS)
  if (!fieldCheck.ok) return { ok: false, error: fieldCheck.error! }

  if (!isValidSku(obj.sku)) return { ok: false, error: 'sku must be letters, digits and dashes, 1-40 characters' }
  if (!isValidPrice(obj.price)) {
    return { ok: false, error: 'price must be a non-negative number with at most 2 decimal places' }
  }
  if (obj.active !== undefined && typeof obj.active !== 'boolean') {
    return { ok: false, error: 'active must be a boolean' }
  }

  return {
    ok: true,
    item: {
      sku: obj.sku as string,
      price: obj.price as number,
      active: obj.active === undefined ? true : (obj.active as boolean),
    },
  }
}

function normalizeOptionalString(
  value: unknown,
  fieldName: string,
  maxLength: number
): { value: string | null; error?: string } {
  if (value === undefined || value === null) return { value: null }
  if (typeof value !== 'string') return { value: null, error: `${fieldName} must be a string` }
  const trimmed = value.trim()
  if (trimmed.length === 0) return { value: null }
  if (trimmed.length > maxLength) return { value: null, error: `${fieldName} must be ${maxLength} characters or fewer` }
  return { value: trimmed }
}
