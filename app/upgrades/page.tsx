import { getCustomerUpgradeCatalog } from '@/lib/orderPage/chainsawUpgrades'
import { resolveUpgradeVisit } from '@/lib/orderPage/upgradeVisit'
import UpgradesPageClient from '@/app/components/UpgradesPageClient'

export const metadata = {
  title: 'Chainsaw Upgrades - Savage Chainsaws',
  robots: { index: false, follow: false },
}

export default async function UpgradesPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>
}) {
  const params = await searchParams
  const from = Array.isArray(params.from) ? params.from[0] : params.from
  const visit = await resolveUpgradeVisit(from)

  return (
    <UpgradesPageClient
      catalog={getCustomerUpgradeCatalog()}
      returnPath={visit.returnPath}
      access={visit.access}
      customerName={visit.customerName}
    />
  )
}
