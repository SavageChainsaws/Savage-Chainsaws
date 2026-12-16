import { describe, it, expect, vi } from 'vitest'
import { resolveLinkAccess } from './orderAccess'

function fakeAdmin(links: Record<string, unknown>[]) {
  const updates: Record<string, unknown>[] = []
  const rawAdmin = {
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn((_col: string, code: string) => ({
          maybeSingle: vi.fn(async () => ({ data: links.find((l) => l.code === code) ?? null })),
        })),
      })),
      update: vi.fn((payload: Record<string, unknown>) => ({
        eq: vi.fn(async (_col: string, id: string) => {
          updates.push({ id, ...payload })
          return {}
        }),
      })),
    })),
  }
  return { admin: rawAdmin as unknown as Parameters<typeof resolveLinkAccess>[0], updates }
}

const activeLink = {
  id: 'link-1',
  customer_id: 'cust-a',
  label: "D'Angelo - fleet buyer Mike",
  revoked_at: null,
  code: 'abc12345',
  customers: { id: 'cust-a', name: "DeAngelo's Land Service" },
}

describe('resolveLinkAccess', () => {
  it('resolves an active code to its customer', async () => {
    const { admin } = fakeAdmin([activeLink])
    const result = await resolveLinkAccess(admin, 'abc12345')
    expect(result).toEqual({ linkId: 'link-1', customerId: 'cust-a', customerName: "DeAngelo's Land Service", label: "D'Angelo - fleet buyer Mike" })
  })

  it('returns null for a malformed code without even querying the DB', async () => {
    const { admin } = fakeAdmin([activeLink])
    expect(await resolveLinkAccess(admin, 'short')).toBeNull()
    expect(admin.from).not.toHaveBeenCalled()
  })

  it('returns null for an unknown well-formed code', async () => {
    const { admin } = fakeAdmin([activeLink])
    expect(await resolveLinkAccess(admin, 'zzzzzzzz')).toBeNull()
  })

  it('returns null for a revoked code - identical shape to unknown, not a different error', async () => {
    const revoked = { ...activeLink, code: 'revoked1', revoked_at: '2026-01-01T00:00:00.000Z' }
    const { admin } = fakeAdmin([revoked])
    expect(await resolveLinkAccess(admin, 'revoked1')).toBeNull()
  })

  it('bumps last_used_at on a successful resolve', async () => {
    const { admin, updates } = fakeAdmin([activeLink])
    await resolveLinkAccess(admin, 'abc12345')
    expect(updates).toHaveLength(1)
    expect(updates[0].id).toBe('link-1')
  })
})
