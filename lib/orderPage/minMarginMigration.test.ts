import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const migration = readFileSync(
  join(__dirname, '..', '..', 'supabase/migrations/20261220213000_customer_min_margin.sql'),
  'utf8'
)

describe('customer min margin migration', () => {
  it('adds a constrained nullable min_margin_pct on order_page_links', () => {
    expect(migration).toMatch(/alter table public\.order_page_links[\s\S]*add column if not exists min_margin_pct numeric\(5,2\)/)
    expect(migration).toMatch(/min_margin_pct >= 0 and min_margin_pct < 95/)
  })

  it('keeps customer_order_sheets and catalog_item_costs admin-only', () => {
    expect(migration).toMatch(/alter table public\.customer_order_sheets enable row level security/)
    expect(migration).toMatch(/admins full access to customer_order_sheets/)
    expect(migration).toMatch(/create table if not exists public\.catalog_item_costs/)
    expect(migration).toMatch(/admins full access to catalog_item_costs/)
    expect(migration).not.toMatch(/grant [^;]*to anon/i)
  })

  it('adds dealer_cost and list_price without requiring PR #141 to land first', () => {
    expect(migration).toMatch(/add column if not exists dealer_cost numeric\(10,2\)/)
    expect(migration).toMatch(/add column if not exists list_price numeric\(10,2\)/)
  })
})
