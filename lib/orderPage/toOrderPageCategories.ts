import type { CustomerCatalogCategory } from './catalogForCustomer'
import type { OrderPageCategory } from './orderPageTypes'

// Narrow mapping used by every order-sheet surface. Cost is never copied
// here - admin cost figures travel on a separate adminView prop that the
// server only attaches after verifying an admin session.
export function toOrderPageCategories(categories: CustomerCatalogCategory[]): OrderPageCategory[] {
  return categories.map((c) => ({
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
}
