import type { createAdminClient } from '@/lib/supabase/admin'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

// Shared by the two public, unauthenticated surfaces this feature adds:
// failed order-link code lookups (3.1 of the spec) and /order/login's
// sign-in-link requests (3.5). Counts rows in public_rate_limits rather
// than anything in-memory, since a route handler has no durable memory of
// its own across invocations/instances.
export const FAILED_CODE_LOOKUP_BUCKET = 'order_link_lookup'
export const FAILED_CODE_LOOKUP_LIMIT = 20
export const FAILED_CODE_LOOKUP_WINDOW_MINUTES = 15

export const ORDER_LOGIN_BUCKET = 'order_login'
export const ORDER_LOGIN_LIMIT = 5
export const ORDER_LOGIN_WINDOW_MINUTES = 15

export async function isPublicRateLimited(
  admin: AdminClient,
  bucket: string,
  key: string,
  max: number,
  windowMinutes: number
): Promise<boolean> {
  const since = new Date(Date.now() - windowMinutes * 60_000).toISOString()
  const { count } = await admin
    .from('public_rate_limits')
    .select('id', { count: 'exact', head: true })
    .eq('bucket', bucket)
    .eq('key', key)
    .gte('created_at', since)
  return (count ?? 0) >= max
}

export async function recordPublicRateLimitHit(admin: AdminClient, bucket: string, key: string): Promise<void> {
  await admin.from('public_rate_limits').insert({ bucket, key })
}

// Best-effort client IP from the one header Vercel's edge network sets -
// never a security boundary by itself (spoofable off-platform), just the
// key this coarse per-IP counter buckets on, same caveat every "rate-limit
// by IP" feature in this codebase would have.
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0]!.trim()
  return 'unknown'
}
