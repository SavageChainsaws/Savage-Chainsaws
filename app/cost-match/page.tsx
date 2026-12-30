import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getSessionInfo } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCostMatchItems } from '@/lib/costMatch/loadCostMatch'
import CostMatchRow from '@/app/components/CostMatchRow'

export const metadata = {
  title: 'Match costs - Savage Chainsaws',
  robots: { index: false, follow: false },
}

// Admin-only. Lists the order-catalog items that still have no dealer
// cost on file, with suggested supplier parts, so Jesse can pick or type
// the right one and save its cost. Shows dealer costs and supplier part
// numbers: never link this from a customer-facing page.
export default async function CostMatchPage() {
  const { user, isAdmin } = await getSessionInfo()
  if (!user || !isAdmin) redirect('/login')

  const admin = createAdminClient()
  if (!admin) redirect('/login')

  const items = await loadCostMatchItems(admin)

  return (
    <main className="min-h-screen bg-black text-white">
      <div className="max-w-2xl mx-auto p-4 space-y-4">
        <div>
          <Link href="/order" className="text-sm text-gray-400 hover:text-white">
            ← Order sheet
          </Link>
          <h1 className="text-2xl font-bold mt-2">Match costs</h1>
          <p className="text-sm text-gray-400 mt-1">
            {items.length === 0
              ? 'Every catalog item has a dealer cost on file.'
              : `${items.length} item${items.length === 1 ? '' : 's'} still need a dealer cost. Tap the right part, or type its part # or cost, then Save. Check the cost against your dealer site if it looks off.`}
          </p>
        </div>
        {items.map((item) => (
          <CostMatchRow key={item.catalogItemId} item={item} />
        ))}
      </div>
    </main>
  )
}
