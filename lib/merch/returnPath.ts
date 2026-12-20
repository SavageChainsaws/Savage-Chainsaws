// Order-link URLs contain a secret access code, and /order* responses
// send Referrer-Policy: no-referrer, so the merch page cannot recover
// the supplies URL from document.referrer or from a query param without
// leaking that code. The order page stores the path in sessionStorage
// on the way to /merch; /merch reads it back for "← Back to Supplies".

export const MERCH_RETURN_STORAGE_KEY = 'savage-merch-return'

export function isSafeOrderReturnPath(path: string | null | undefined): path is string {
  if (!path) return false
  if (path.includes('?') || path.includes('#') || path.includes('\\') || path.includes('..')) return false
  if (path === '/order') return true
  const match = path.match(/^\/order\/([^/]+)$/)
  if (!match) return false
  const segment = match[1]
  if (segment === 'login') return false
  return /^[A-Za-z0-9-]+$/.test(segment)
}

export function rememberMerchReturnPath(path: string): void {
  if (typeof window === 'undefined') return
  if (!isSafeOrderReturnPath(path)) {
    sessionStorage.removeItem(MERCH_RETURN_STORAGE_KEY)
    return
  }
  sessionStorage.setItem(MERCH_RETURN_STORAGE_KEY, path)
}

export function readMerchReturnPath(): string | null {
  if (typeof window === 'undefined') return null
  const stored = sessionStorage.getItem(MERCH_RETURN_STORAGE_KEY)
  return isSafeOrderReturnPath(stored) ? stored : null
}
