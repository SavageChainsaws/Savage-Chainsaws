import { redirect } from 'next/navigation'
import { getSessionInfo } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadPricedCustomerCatalog } from '@/lib/orderPage/customerMarginPricing'
import { loadCatalogCostsBySku, loadCustomersWithCatalogs } from '@/lib/orderPage/catalogCosts'
import { toOrderPageCategories } from '@/lib/orderPage/toOrderPageCategories'
import type { AdminOrderView } from '@/lib/orderPage/orderPageTypes'
import OrderPageClient from '@/app/components/OrderPageClient'
import { upgradesHrefForReturnPath } from '@/lib/orderPage/upgradeReturnPath'

export const metadata = {
  title: 'Order - Savage Chainsaws',
  robots: { index: false, follow: false },
}

// Authenticated landing page for the two non-link access paths (spec
// 3.5/3.6): an order-only user (customer_order_users), or an existing
// full customer login using the portal's "Supplies" button. Resolves
// the customer from the SESSION only - never from anything the browser
// could pass in - so this can only ever render that one signed-in
// identity's own catalog.
//
// An admin session is the one exception: Jesse uses this same URL as a
// reference order sheet, with Cost & Retail figures loaded only after
// isAdmin is confirmed. Cost is never queried on the customer/order-user
// branches below.
export default async function OrderPage({
  searchParams,
}: {
  searchParams: Promise<{ customer?: string }>
}) {
  const { user, isAdmin, orderUser } = await getSessionInfo()
  if (!user) redirect('/order/login')

  const admin = createAdminClient()
  if (!admin) redirect('/order/login')

  if (isAdmin) {
    const params = await searchParams
    const customers = await loadCustomersWithCatalogs(admin)
    const requestedId = params.customer && customers.some((c) => c.id === params.customer) ? params.customer : null
    const selected = customers.find((c) => c.id === requestedId) ?? customers[0] ?? null

    const categories = selected ? await loadPricedCustomerCatalog(admin, selected.id) : []
    const pageCategories = toOrderPageCategories(categories)
    const skus = pageCategories.flatMap((c) => c.items.map((i) => i.sku))
    const costsBySku = await loadCatalogCostsBySku(admin, skus)
    const adminView: AdminOrderView = {
      costsBySku,
      customers,
      selectedCustomerId: selected?.id ?? null,
    }

    return (
      <OrderPageClient
        customerName={selected?.name || 'Order sheet'}
        categories={pageCategories}
        access={{ kind: 'admin' }}
        adminView={adminView}
        upgradesHref={upgradesHrefForReturnPath('/order')}
      />
    )
  }

  let customerId: string
  let customerName: string
  let access: { kind: 'order_user'; orderUserId: string } | { kind: 'portal' }

  if (orderUser) {
    customerId = orderUser.customerId
    access = { kind: 'order_user', orderUserId: orderUser.id }
    const { data: customer } = await admin.from('customers').select('name').eq('id', customerId).maybeSingle()
    customerName = customer?.name || 'Your account'
  } else {
    const { data: customer } = await admin.from('customers').select('id, name').eq('auth_user_id', user.id).maybeSingle()
    if (!customer) redirect('/order/login')
    customerId = customer.id
    customerName = customer.name
    access = { kind: 'portal' }
  }

  const categories = await loadPricedCustomerCatalog(admin, customerId)
  return (
    <OrderPageClient
      customerName={customerName}
      categories={toOrderPageCategories(categories)}
      access={access}
      upgradesHref={upgradesHrefForReturnPath('/order')}
    />
  )
}
