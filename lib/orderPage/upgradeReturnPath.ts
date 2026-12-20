import { parseOrderPagePath } from './linkCode'

// Only allow returning to the supplies order page itself. Anything else
// (an absolute URL, a protocol-relative URL, a nested path) is rejected
// so `from` can never become an open redirect.
export function parseUpgradeReturnPath(from: unknown): string | null {
  if (typeof from !== 'string') return null
  const path = from.trim()
  if (path === '/order') return '/order'
  if (!path.startsWith('/order/')) return null
  const segment = path.slice('/order/'.length)
  if (!segment || segment.includes('/') || segment.includes('?') || segment.includes('#') || segment.includes('\\')) return null
  if (segment === 'login') return null
  if (!parseOrderPagePath(segment)) return null
  return `/order/${segment}`
}

export function upgradesHrefForReturnPath(returnPath: string | null): string {
  if (!returnPath) return '/upgrades'
  return `/upgrades?from=${encodeURIComponent(returnPath)}`
}
