import { notFound } from 'next/navigation'
import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { getSessionInfo } from '@/lib/supabase/server'
import { parseOrderPagePath } from '@/lib/orderPage/linkCode'
import { resolveLinkAccess } from '@/lib/orderPage/orderAccess'
import { loadPricedCustomerCatalog } from '@/lib/orderPage/customerMarginPricing'
import { loadCatalogCostsBySku } from '@/lib/orderPage/catalogCosts'
import { toOrderPageCategories } from '@/lib/orderPage/toOrderPageCategories'
import type { AdminOrderView } from '@/lib/orderPage/orderPageTypes'
import {
  isPublicRateLimited,
  recordPublicRateLimitHit,
  FAILED_CODE_LOOKUP_BUCKET,
  FAILED_CODE_LOOKUP_LIMIT,
  FAILED_CODE_LOOKUP_WINDOW_MINUTES,
} from '@/lib/orderPage/publicRateLimit'
import OrderPageClient from '@/app/components/OrderPageClient'
import { upgradesHrefForReturnPath } from '@/lib/orderPage/upgradeReturnPath'

export const metadata = {
  title: 'Order - Savage Chainsaws',
  robots: { index: false, follow: false },
}

// Public, unauthenticated - spec 3.1. The slug half of the segment is
// read ONLY for display/redirect purposes elsewhere; it is never consulted
// here for access at all - only parseOrderPagePath's extracted `code` is
// ever looked up, so a stale or guessed slug with a still-valid code
// behaves identically to the canonical slug.
//
// Cost figures are loaded only after getSessionInfo() reports an admin
// session. An unauthenticated visitor, a customer, or an order-only user
// never receives cost data in HTML, the RSC payload, or this page's props.
// Customer-facing prices may already include a server-side min-margin
// adjustment; the margin, dealer cost, and list price themselves are never
// attached to the public category payload.
export default async function OrderLinkPage({ params }: { params: Promise<{ segment: string }> }) {
  const { segment } = await params
  const admin = createAdminClient()
  if (!admin) notFound()

  const headersList = await headers()
  const ip = (headersList.get('x-forwarded-for') || 'unknown').split(',')[0]!.trim()

  const parsed = parseOrderPagePath(segment)
  const access = parsed ? await resolveLinkAccess(admin, parsed.code) : null
  if (!access) {
    // Rate-limits only FAILED lookups (3.1) - a bookmarked, still-valid
    // link is never slowed down by this. The response is identical either
    // way; a limiter that's already tripped just adds a delay before the
    // same generic page renders, to blunt a code-guessing script without
    // ever revealing that the limit exists.
    const limited = await isPublicRateLimited(admin, FAILED_CODE_LOOKUP_BUCKET, ip, FAILED_CODE_LOOKUP_LIMIT, FAILED_CODE_LOOKUP_WINDOW_MINUTES)
    await recordPublicRateLimitHit(admin, FAILED_CODE_LOOKUP_BUCKET, ip)
    if (limited) await new Promise((resolve) => setTimeout(resolve, 2000))
    notFound()
  }

  const categories = await loadPricedCustomerCatalog(admin, access.customerId, { linkId: access.linkId })
  const pageCategories = toOrderPageCategories(categories)

  const { isAdmin } = await getSessionInfo()
  let adminView: AdminOrderView | undefined
  if (isAdmin) {
    const skus = pageCategories.flatMap((c) => c.items.map((i) => i.sku))
    adminView = {
      costsBySku: await loadCatalogCostsBySku(admin, skus),
      customers: [],
      selectedCustomerId: access.customerId,
    }
  }

  return (
    <OrderPageClient
      customerName={access.customerName}
      categories={pageCategories}
      access={{ kind: 'link', linkId: access.linkId }}
      adminView={adminView}
      upgradesHref={upgradesHrefForReturnPath(`/order/${segment}`)}
    />
  )
}
