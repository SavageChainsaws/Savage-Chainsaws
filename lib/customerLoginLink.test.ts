import { describe, it, expect } from 'vitest'
import { generateCustomerOneTimeLoginLink, NO_EMAIL_MESSAGE } from './customerLoginLink'

type Row = Record<string, unknown>

function createFakeAdmin(opts: {
  customer: Row | null
  users?: { id: string; email: string }[]
  otherCustomerAuthId?: string | null
  referralAuthId?: string | null
  adminUserId?: string | null
  orderUser?: Row | null
  generateTokens?: string[]
}) {
  const users = [...(opts.users || [])]
  const customer = opts.customer ? { ...opts.customer } : null
  const orderUser = opts.orderUser ? { ...opts.orderUser } : null
  const generateTokens = [...(opts.generateTokens || ['token-1', 'token-2'])]
  const generateCalls: { type: string; email: string }[] = []
  const createdUsers: { email: string }[] = []
  const customerUpdates: Row[] = []
  const orderUpdates: Row[] = []

  function table(name: string) {
    const filters: { col: string; val: unknown; kind: 'eq' | 'neq' | 'ilike' }[] = []
    const api = {
      select: () => api,
      update: (patch: Row) => {
        const updater = {
          eq: (col: string, val: unknown) => {
            filters.push({ col, val, kind: 'eq' })
            if (name === 'customers' && customer && filters.every(f => customer[f.col] === f.val || f.kind !== 'eq')) {
              Object.assign(customer, patch)
              customerUpdates.push(patch)
            }
            if (name === 'customer_order_users' && orderUser && orderUser.id === val) {
              Object.assign(orderUser, patch)
              orderUpdates.push(patch)
            }
            return Promise.resolve({ error: null })
          },
        }
        return updater
      },
      eq: (col: string, val: unknown) => {
        filters.push({ col, val, kind: 'eq' })
        return api
      },
      neq: (col: string, val: unknown) => {
        filters.push({ col, val, kind: 'neq' })
        return api
      },
      ilike: (col: string, val: unknown) => {
        filters.push({ col, val, kind: 'ilike' })
        return api
      },
      maybeSingle: async () => {
        if (name === 'customers') {
          const byId = filters.find(f => f.col === 'id' && f.kind === 'eq')
          const byAuth = filters.find(f => f.col === 'auth_user_id' && f.kind === 'eq')
          const notId = filters.find(f => f.col === 'id' && f.kind === 'neq')
          if (byAuth) {
            if (opts.otherCustomerAuthId && opts.otherCustomerAuthId === byAuth.val && (!notId || notId.val !== 'other')) {
              return { data: { id: 'other-customer' }, error: null }
            }
            return { data: null, error: null }
          }
          if (byId && customer && customer.id === byId.val) return { data: customer, error: null }
          return { data: null, error: null }
        }
        if (name === 'profiles') {
          const id = filters.find(f => f.col === 'id')?.val
          if (opts.adminUserId && id === opts.adminUserId) return { data: { role: 'admin' }, error: null }
          return { data: null, error: null }
        }
        if (name === 'referral_sources') {
          const authId = filters.find(f => f.col === 'auth_user_id')?.val
          if (opts.referralAuthId && authId === opts.referralAuthId) return { data: { id: 'ref-1' }, error: null }
          return { data: null, error: null }
        }
        if (name === 'customer_order_users') {
          if (!orderUser) return { data: null, error: null }
          const customerId = filters.find(f => f.col === 'customer_id')?.val
          const email = String(filters.find(f => f.col === 'email')?.val || '')
          if (orderUser.customer_id === customerId && String(orderUser.email).toLowerCase() === email.toLowerCase()) {
            return { data: orderUser, error: null }
          }
          return { data: null, error: null }
        }
        return { data: null, error: null }
      },
    }
    return api
  }

  const admin = {
    from: (name: string) => table(name),
    auth: {
      admin: {
        getUserById: async (id: string) => {
          const user = users.find(u => u.id === id)
          return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'not found' } }
        },
        createUser: async ({ email }: { email: string }) => {
          const existing = users.find(u => u.email.toLowerCase() === email.toLowerCase())
          if (existing) return { data: { user: null }, error: { message: 'User already registered' } }
          const user = { id: `user-${users.length + 1}`, email }
          users.push(user)
          createdUsers.push({ email })
          return { data: { user }, error: null }
        },
        listUsers: async () => ({ data: { users }, error: null }),
        generateLink: async ({ type, email }: { type: string; email: string }) => {
          generateCalls.push({ type, email })
          const hashed_token = generateTokens.shift() || `token-${generateCalls.length}`
          return {
            data: {
              properties: {
                hashed_token,
                action_link: `https://example.supabase.co/auth/v1/verify?token=${hashed_token}`,
              },
              user: users.find(u => u.email === email) || { id: 'x', email },
            },
            error: null,
          }
        },
      },
    },
  }

  return { admin, customer, orderUser, generateCalls, createdUsers, customerUpdates, orderUpdates }
}

describe('generateCustomerOneTimeLoginLink', () => {
  it('refuses to generate a link when the customer has no email on file', async () => {
    const { admin } = createFakeAdmin({
      customer: { id: 'c1', email: null, auth_user_id: null },
    })
    const result = await generateCustomerOneTimeLoginLink(admin as never, 'c1', 'https://app.example.com')
    expect(result).toEqual({ success: false, message: NO_EMAIL_MESSAGE })
  })

  it('creates and links a portal login, attaches a matching order-user row, and returns a recovery callback URL', async () => {
    const fake = createFakeAdmin({
      customer: { id: 'c1', email: 'Cox@Example.com', auth_user_id: null },
      orderUser: { id: 'ou1', customer_id: 'c1', email: 'cox@example.com', user_id: null, active: true },
    })

    const result = await generateCustomerOneTimeLoginLink(fake.admin as never, 'c1', 'https://app.example.com')
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.url).toContain('https://app.example.com/auth/callback?token_hash=token-1')
    expect(result.url).toContain('type=recovery')
    expect(result.url).toContain('next=%2Freset-password')
    expect(fake.createdUsers).toEqual([{ email: 'cox@example.com' }])
    expect(fake.customer?.auth_user_id).toBe('user-1')
    expect(fake.orderUser?.user_id).toBe('user-1')
    expect(fake.generateCalls).toEqual([{ type: 'recovery', email: 'cox@example.com' }])
  })

  it('mints a fresh recovery link on every call', async () => {
    const fake = createFakeAdmin({
      customer: { id: 'c1', email: 'pat@example.com', auth_user_id: 'user-9' },
      users: [{ id: 'user-9', email: 'pat@example.com' }],
      generateTokens: ['first-token', 'second-token'],
    })

    const first = await generateCustomerOneTimeLoginLink(fake.admin as never, 'c1', 'https://app.example.com')
    const second = await generateCustomerOneTimeLoginLink(fake.admin as never, 'c1', 'https://app.example.com')
    expect(first.success && first.url).toContain('first-token')
    expect(second.success && second.url).toContain('second-token')
    expect(fake.generateCalls).toHaveLength(2)
    expect(fake.createdUsers).toHaveLength(0)
  })

  it('does not attach an auth account that already belongs to another customer', async () => {
    const fake = createFakeAdmin({
      customer: { id: 'c1', email: 'taken@example.com', auth_user_id: null },
      users: [{ id: 'user-taken', email: 'taken@example.com' }],
      otherCustomerAuthId: 'user-taken',
    })

    const result = await generateCustomerOneTimeLoginLink(fake.admin as never, 'c1', 'https://app.example.com')
    expect(result).toEqual({ success: false, message: 'That email is already linked to a different account.' })
    expect(fake.customer?.auth_user_id).toBeNull()
    expect(fake.generateCalls).toHaveLength(0)
  })
})

describe('admin action gate', () => {
  it('generateCustomerOneTimeLoginLinkAction checks isAdmin before generating a link', async () => {
    const { readFileSync } = await import('fs')
    const { join } = await import('path')
    const content = readFileSync(join(process.cwd(), 'app/actions/customerLoginLink.ts'), 'utf8')
    expect(content).toMatch(/getSessionInfo\(\)/)
    expect(content).toMatch(/if \(!isAdmin\) throw new Error\('Not authorized'\)/)
    expect(content).toMatch(/createAdminClient\(\)/)
  })
})
