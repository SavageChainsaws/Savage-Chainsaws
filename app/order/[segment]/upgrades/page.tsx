import { notFound } from 'next/navigation'
import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { parseOrderPagePath } from '@/lib/orderPage/linkCode'
import { resolveLinkAccess } from '@/lib/orderPage/orderAccess'
import {
  isPublicRateLimited,
  recordPublicRateLimitHit,
  FAILED_CODE_LOOKUP_BUCKET,
  FAILED_CODE_LOOKUP_LIMIT,
  FAILED_CODE_LOOKUP_WINDOW_MINUTES,
} from '@/lib/orderPage/publicRateLimit'
import { getCustomerUpgradeCatalog } from '@/lib/orderPage/chainsawUpgrades'
import UpgradesPageClient from '@/app/components/UpgradesPageClient'

export const metadata = {
  title: 'Chainsaw Upgrades - Savage Chainsaws',
  robots: { index: false, follow: false },
}

export default async function OrderLinkUpgradesPage({ params }: { params: Promise<{ segment: string }> }) {
  const { segment } = await params
  const admin = createAdminClient()
  if (!admin) notFound()

  const parsed = parseOrderPagePath(segment)
  const access = parsed ? await resolveLinkAccess(admin, parsed.code) : null
  if (!access) {
    const headersList = await headers()
    const ip = (headersList.get('x-forwarded-for') || 'unknown').split(',')[0]!.trim()
    const limited = await isPublicRateLimited(admin, FAILED_CODE_LOOKUP_BUCKET, ip, FAILED_CODE_LOOKUP_LIMIT, FAILED_CODE_LOOKUP_WINDOW_MINUTES)
    await recordPublicRateLimitHit(admin, FAILED_CODE_LOOKUP_BUCKET, ip)
    if (limited) await new Promise((resolve) => setTimeout(resolve, 2000))
    notFound()
  }

  return (
    <UpgradesPageClient
      catalog={getCustomerUpgradeCatalog()}
      returnPath={`/order/${segment}`}
      access={{ kind: 'link', linkId: access.linkId }}
      customerName={access.customerName}
    />
  )
}
