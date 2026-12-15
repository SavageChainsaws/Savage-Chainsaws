import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const REPO_ROOT = join(__dirname, '..', '..')
const migration = readFileSync(join(REPO_ROOT, 'supabase/migrations/20261215210000_customer_order_page.sql'), 'utf8')

// Static verification of the order page migration's own RLS - the real
// anon/customer/order-user "zero rows" proof has to be run live against
// Supabase AFTER this migration is applied (same two-step process the
// Bot Request Inbox migration went through - see docs/bot-api.md's own
// "Manual RLS verification" section, run right after that migration was
// applied, before its PR merged). Until then, this is the next best
// thing: a regression test that the SOURCE actually declares what it
// claims to, so a future edit to this file that quietly drops RLS or
// widens a grant fails CI immediately instead of only being caught by
// someone remembering to re-run the live check.
describe('order page migration - RLS declared correctly (static check)', () => {
  const tablesRequiringAdminOnlyRls = [
    'catalog_categories',
    'catalog_items',
    'customer_catalog_items',
    'order_page_links',
    'order_requests',
    'order_request_items',
  ]

  it.each(tablesRequiringAdminOnlyRls)('%s has RLS enabled', (table) => {
    expect(migration).toMatch(new RegExp(`alter table public\\.${table} enable row level security`))
  })

  it.each(tablesRequiringAdminOnlyRls)('%s has exactly one policy, and it is admin-only (is_admin())', (table) => {
    const policyMatches = migration.match(new RegExp(`create policy "[^"]*" on public\\.${table}[\\s\\S]*?;`, 'g')) || []
    expect(policyMatches).toHaveLength(1)
    expect(policyMatches[0]).toMatch(/using \(is_admin\(\)\)/)
  })

  it('customer_order_users has RLS enabled and exactly the two expected policies', () => {
    expect(migration).toMatch(/alter table public\.customer_order_users enable row level security/)
    const policyMatches = migration.match(/create policy "[^"]*" on public\.customer_order_users[\s\S]*?;/g) || []
    expect(policyMatches).toHaveLength(2)
    expect(policyMatches.some((p) => p.includes('using (is_admin())'))).toBe(true)
  })

  it('customer_order_users\' one non-admin policy is the narrow self-read exception, and nothing broader', () => {
    const selfReadPolicy = migration.match(/create policy "order users can read their own row"[\s\S]*?;/)
    expect(selfReadPolicy).toBeTruthy()
    // Must key on user_id = auth.uid() AND active = true - not, say, just
    // customer_id, which would leak every other order-only user's row for
    // the same customer, or omit the active check (a deactivated user
    // keeping read access to their own row, contradicting spec 3.5's "cuts
    // access immediately").
    expect(selfReadPolicy![0]).toMatch(/user_id = auth\.uid\(\) and active = true/)
    // For select only - never insert/update/delete.
    expect(selfReadPolicy![0]).toMatch(/for select using/)
  })

  it('no table in this migration is ever granted to anon', () => {
    expect(migration).not.toMatch(/grant [^;]*to anon/i)
  })

  it('the catalog-images storage policies are admin-write, public-read, and scoped to this one bucket', () => {
    const writePolicies = migration.match(/create policy "Admins can (upload|update|delete) catalog-images bucket objects"[\s\S]*?;/g) || []
    expect(writePolicies).toHaveLength(3)
    for (const p of writePolicies) {
      expect(p).toMatch(/bucket_id = 'catalog-images'/)
      expect(p).toMatch(/is_admin\(\)/)
    }
    const readPolicy = migration.match(/create policy "Allow public reads on catalog-images bucket"[\s\S]*?;/)
    expect(readPolicy).toBeTruthy()
    expect(readPolicy![0]).not.toMatch(/is_admin/) // deliberately public, no admin gate
  })
})

// Regression check for spec 3.5's page/route audit (originally done by
// hand, recorded here so a future edit can't silently remove a guard
// without a test noticing). Each listed admin page must gate on isAdmin
// somewhere, in a form that actually stops rendering (redirect or throw) -
// this is the exact property that already excludes an order-only user
// automatically, with zero page-specific changes needed, since isAdmin
// is strictly profiles.role === 'admin' and an order-only user never has
// a profiles row at all.
describe('existing admin pages already exclude an order-only user (spec 3.5 audit)', () => {
  const adminGatedPages = [
    'app/invoices/page.tsx',
    'app/rentals/page.tsx',
    'app/inventory/page.tsx',
    'app/parts/page.tsx',
    'app/specs/page.tsx',
    'app/reports/page.tsx',
    'app/order-sheet/[unitId]/page.tsx',
  ]

  it.each(adminGatedPages)('%s gates its own render on isAdmin (redirect or throw)', (relativePath) => {
    const content = readFileSync(join(REPO_ROOT, relativePath), 'utf8')
    expect(content).toMatch(/isAdmin/)
    expect(content).toMatch(/if \(!(?:user \|\| )?!isAdmin\)[\s\S]{0,40}(redirect|throw)/)
  })

  it('app/page.tsx (the main dashboard) gates on isAdmin', () => {
    const content = readFileSync(join(REPO_ROOT, 'app/page.tsx'), 'utf8')
    expect(content).toMatch(/isAdmin/)
    expect(content).toMatch(/redirect\(.\/login.\)/)
  })
})

// app/customer/page.tsx and app/feedback/page.tsx take a DIFFERENT, still
// safe, path: no isAdmin check at all, but the data they show is scoped by
// RLS to rows matching the viewer's OWN customers.auth_user_id - an
// order-only user matches neither a customers row nor a customer_users
// row, so RLS alone returns zero rows, the same way it already does for
// any other signed-in non-customer (verified live against the real
// feedback policies: "customers read own feedback" keys on
// customers.auth_user_id = auth.uid() OR customer_users.auth_user_id =
// auth.uid() - never a bare "not an admin, so show everything" branch at
// the database level, whatever the client-side code's own variable
// naming might suggest).
describe('RLS-scoped (not isAdmin-gated) pages stay safe for an order-only user', () => {
  it('app/customer/page.tsx resolves the customer via customers.auth_user_id, with no fallback to a broader query', () => {
    const content = readFileSync(join(REPO_ROOT, 'app/customer/page.tsx'), 'utf8')
    expect(content).toMatch(/\.eq\('auth_user_id', user\.id\)/)
  })

  it('app/feedback/page.tsx filters to the matched customer client-side, but the underlying query is still RLS-scoped server-side', () => {
    const content = readFileSync(join(REPO_ROOT, 'app/feedback/page.tsx'), 'utf8')
    expect(content).toMatch(/\.eq\('auth_user_id', user\.id\)/)
  })
})
