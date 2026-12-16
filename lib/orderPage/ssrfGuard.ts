import { promises as dns } from 'dns'

// Coarse but covers every realistic SSRF target: loopback, RFC1918
// private ranges, link-local, CGNAT, multicast/reserved, and the IPv6
// equivalents. Used both on the literal hostname (if someone passes a raw
// IP as the "image URL" host) and on every DNS-resolved address before
// this app's own server ever fetches from it.
export function isPrivateOrReservedIp(ip: string): boolean {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    const parts = ip.split('.').map(Number)
    const [a, b] = parts
    if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true // malformed - fail closed
    if (a === 0) return true
    if (a === 10) return true
    if (a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT (RFC 6598)
    if (a >= 224) return true // multicast + reserved
    return false
  }
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true // unique local, fc00::/7
  if (lower.startsWith('fe80')) return true // link-local
  if (lower.startsWith('::ffff:')) {
    // IPv4-mapped IPv6 - unwrap and re-check the embedded IPv4 address.
    return isPrivateOrReservedIp(lower.replace('::ffff:', ''))
  }
  return false
}

export type UrlShapeCheck = { ok: true; url: URL } | { ok: false; error: string }

// First-pass check, no network - https only (no scheme-downgrade tricks,
// no file:/gopher:/data: URL games), no localhost, and no literal private
// IP typed directly as the host. Does NOT guarantee the hostname doesn't
// resolve to a private address - resolvesOnlyToPublicAddresses below is
// the actual DNS-level check, required before ever fetching.
export function isAllowedImageUrlShape(rawUrl: string): UrlShapeCheck {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return { ok: false, error: 'not a valid URL' }
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'only https URLs are allowed' }
  const hostname = url.hostname.toLowerCase()
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return { ok: false, error: 'localhost is not allowed' }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname.includes(':')) {
    if (isPrivateOrReservedIp(hostname)) return { ok: false, error: 'private/reserved IP addresses are not allowed' }
  }
  return { ok: true, url }
}

export type DnsResolver = (hostname: string) => Promise<{ address: string }[]>

const defaultResolver: DnsResolver = (hostname) => dns.lookup(hostname, { all: true })

// The real SSRF defense: resolves the hostname and rejects if ANY
// returned address is private/reserved - a hostname that resolves to a
// mix of public and internal addresses is rejected outright, not
// partially trusted. `resolver` is injectable so this is testable without
// touching real DNS; the route itself always calls with the default.
//
// Known gap, disclosed rather than silently assumed away: this resolves
// once, here, before fetching - a DNS record that changes between this
// check and the actual fetch (classic DNS-rebinding) is not re-verified
// at connection time, since Node's fetch doesn't expose a way to pin the
// already-resolved address for the request that follows. Acceptable for
// this app's actual threat model (an internal admin typing a supplier
// URL, not a continuously-probed public attack surface) but worth
// revisiting if this endpoint is ever opened up further.
export async function resolvesOnlyToPublicAddresses(hostname: string, resolver: DnsResolver = defaultResolver): Promise<boolean> {
  try {
    const records = await resolver(hostname)
    if (records.length === 0) return false
    return records.every((r) => !isPrivateOrReservedIp(r.address))
  } catch {
    return false
  }
}

export const ALLOWED_IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // matches the catalog-images bucket's own file_size_limit

export function extensionForContentType(contentType: string): string | null {
  if (contentType === 'image/jpeg') return 'jpg'
  if (contentType === 'image/png') return 'png'
  if (contentType === 'image/webp') return 'webp'
  return null
}
