import { createAdminClient } from '@/lib/supabase/admin'
import { loadRetailCatalog } from '@/lib/orderPage/retailCatalog'
import { PUBLIC_RETAIL_CALLOUT } from '@/lib/orderPage/quotePrice'
import type { OrderPageCategory } from '@/lib/orderPage/orderPageTypes'
import OrderPageClient from '@/app/components/OrderPageClient'

export const metadata = {
  title: 'Retail Catalog - Savage Chainsaws',
  description: 'Savage Chainsaws full-retail parts catalog. Standard retail pricing for walk-in and DIY customers.',
}

export const dynamic = 'force-dynamic'

// Public, no-login, full-retail catalog. Prices come only from the
// server-side retail loader - never from a query parameter, never from
// a customer's custom catalog, and never from the browser.
export default async function PublicRetailCatalogPage() {
  const admin = createAdminClient()
  const categories = admin ? await loadRetailCatalog(admin) : []
  const pageCategories: OrderPageCategory[] = categories.map((c) => ({
    slug: c.slug,
    name: c.name,
    items: c.items.map((i) => ({
      sku: i.sku,
      name: i.name,
      subcategory: i.subcategory,
      specs: i.specs,
      notes: i.notes,
      price: i.price,
      imageUrl: i.imageUrl,
    })),
  }))

  return (
    <OrderPageClient
      customerName="Retail catalog"
      categories={pageCategories}
      access={{ kind: 'catalog' }}
      banner={PUBLIC_RETAIL_CALLOUT}
    />
  )
}
