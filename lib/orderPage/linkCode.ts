import { randomBytes } from 'crypto'

// Crockford-style base32: lowercase, no i/l/o/u (visually ambiguous with 1/1/0/v).
const BASE32_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'
const CODE_BYTES = 5 // 5 bytes = 40 bits = 8 base32 chars, meets the spec's "at least 8 chars / 40 bits" floor exactly
const CODE_LENGTH = 8

export function generateLinkCode(): string {
  const bytes = randomBytes(CODE_BYTES)
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  let code = ''
  for (let i = 0; i < CODE_LENGTH; i++) {
    const chunk = bits.slice(i * 5, i * 5 + 5)
    code += BASE32_ALPHABET[parseInt(chunk, 2)]
  }
  return code
}

export function isWellFormedLinkCode(code: string): boolean {
  return new RegExp(`^[${BASE32_ALPHABET}]{${CODE_LENGTH},}$`).test(code)
}

const RESERVED_SLUGS = new Set([
  'login',
  'admin',
  'api',
  'catalog',
  'order',
  'orders',
  'new',
  'edit',
  'delete',
  'settings',
  'account',
  'auth',
  'static',
  'assets',
  'public',
  'www',
  'app',
  'help',
  'support',
  'signup',
  'signin',
  'logout',
])

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug)
}

export function isValidSlugFormat(slug: string): boolean {
  if (slug.length < 2 || slug.length > 60) return false
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return false
  return !isReservedSlug(slug)
}

export function suggestSlugFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'customer'
}

export interface ParsedOrderPagePath {
  slugPart: string
  code: string
}

/**
 * Splits an /order/<segment> path on the LAST hyphen only, per spec:
 * the slug is cosmetic, the code (everything after the final hyphen)
 * is the sole access check.
 */
export function parseOrderPagePath(segment: string): ParsedOrderPagePath | null {
  const lastHyphen = segment.lastIndexOf('-')
  if (lastHyphen === -1 || lastHyphen === segment.length - 1) return null
  return {
    slugPart: segment.slice(0, lastHyphen),
    code: segment.slice(lastHyphen + 1),
  }
}

export function buildOrderPageUrl(baseUrl: string, slug: string, code: string): string {
  return `${baseUrl.replace(/\/$/, '')}/order/${slug}-${code}`
}
