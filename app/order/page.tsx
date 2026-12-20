import { redirect } from 'next/navigation'
import { getSessionInfo } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadCustomerCatalog } from '@/lib/orderPage/catalogForCustomer'
import OrderPageClient, { type OrderPageCategory } from '@/app/components/OrderPageClient'
import { upgradesHrefForReturnPath } from '@/lib/orderPage/upgradeReturnPath'

export const metadata = {
  title: 'Order - Savage Chainsaws',
  robots: { index: false, follow: false },
}

// Authenticated landing page for the two non-link access paths (spec
// 3.5/3.6): an order-only user (customer_order_users), or an existing
// full customer login using the portal's "Order parts" button. Resolves
// the customer from the SESSION only - never from anything the browser
// could pass in - so this can only ever render that one signed-in
// identity's own catalog.
export default async function OrderPage() {
  const { user, isAdmin, orderUser } = await getSessionInfo()
  if (!user) redirect('/order/login')
  // An admin has no customer catalog of its own and no business here -
  // every other admin page already excludes a non-admin the same way this
  // excludes an admin, so this is the one deliberate exception, not an
  // oversight.
  if (isAdmin) redirect('/')

  const admin = createAdminClient()
  if (!admin) redirect('/order/login')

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

  const categories = await loadCustomerCatalog(admin, customerId)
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

  return <OrderPageClient customerName={customerName} categories={pageCategories} access={access} upgradesHref={upgradesHrefForReturnPath('/order')} />
}
