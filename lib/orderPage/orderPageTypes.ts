export type OrderPageItem = {
  sku: string
  name: string
  subcategory: string | null
  specs: string | null
  notes: string | null
  price: number
  imageUrl: string | null
}

export type OrderPageCategory = {
  slug: string
  name: string
  items: OrderPageItem[]
}

export type AdminOrderCustomerOption = {
  id: string
  name: string
}

// Present ONLY when the server has already verified an admin session.
// costsBySku is never attached to the customer-facing catalog payload.
export type AdminOrderView = {
  costsBySku: Record<string, number>
  customers: AdminOrderCustomerOption[]
  selectedCustomerId: string | null
}
