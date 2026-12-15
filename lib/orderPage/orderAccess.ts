import type { createAdminClient } from '@/lib/supabase/admin'
import { isWellFormedLinkCode } from './linkCode'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type LinkAccess = { linkId: string; customerId: string; customerName: string; label: string }

// The ONLY way a code ever grants access (spec 3.1): looked up by the code
// alone, never the slug (the slug in the URL is cosmetic and is never
// even read here) - an unknown, malformed, or revoked code all return
// null identically, so the caller can show the exact same generic failure
// page for every case, with no hint which one it was.
export async function resolveLinkAccess(admin: AdminClient, code: string): Promise<LinkAccess | null> {
  if (!isWellFormedLinkCode(code)) return null

  const { data: link } = await admin
    .from('order_page_links')
    .select('id, customer_id, label, revoked_at, customers(id, name)')
    .eq('code', code)
    .maybeSingle()
  if (!link || link.revoked_at) return null

  const customer = Array.isArray(link.customers) ? link.customers[0] : link.customers
  if (!customer) return null

  // Best-effort freshness marker for the admin link manager - never blocks
  // or slows the actual page render if this update fails.
  void admin.from('order_page_links').update({ last_used_at: new Date().toISOString() }).eq('id', link.id)

  return { linkId: link.id, customerId: customer.id, customerName: customer.name, label: link.label }
}
