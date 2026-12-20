import { normalizeEmail } from '@/lib/text'
import type { createAdminClient } from '@/lib/supabase/admin'

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>

export type CustomerLoginLinkResult =
  | { success: true; url: string }
  | { success: false; message: string }

const NO_EMAIL_MESSAGE = 'Add an email to generate a login link'

function generateDefaultPassword() {
  return `Savage${Math.floor(1000 + Math.random() * 9000)}!`
}

export function buildCustomerLoginCallbackUrl(origin: string, hashedToken: string): string {
  return `${origin}/auth/callback?token_hash=${encodeURIComponent(hashedToken)}&type=recovery&next=${encodeURIComponent('/reset-password')}`
}

async function findAuthUserByEmail(admin: AdminClient, email: string) {
  const target = email.toLowerCase()
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (error) return { user: null, error: error.message }
    const match = data.users.find(user => (user.email || '').toLowerCase() === target)
    if (match) return { user: match, error: null }
    if (data.users.length < 200) return { user: null, error: null }
  }
  return { user: null, error: null }
}

async function authUserIsAdmin(admin: AdminClient, userId: string): Promise<boolean> {
  const { data } = await admin.from('profiles').select('role').eq('id', userId).maybeSingle()
  return data?.role === 'admin'
}

async function authUserOwnedElsewhere(
  admin: AdminClient,
  userId: string,
  customerId: string
): Promise<boolean> {
  const { data: otherCustomer } = await admin
    .from('customers')
    .select('id')
    .eq('auth_user_id', userId)
    .neq('id', customerId)
    .maybeSingle()
  if (otherCustomer) return true

  const { data: referral } = await admin
    .from('referral_sources')
    .select('id')
    .eq('auth_user_id', userId)
    .maybeSingle()
  return !!referral
}

async function ensureOrderUserLinked(
  admin: AdminClient,
  customerId: string,
  email: string,
  userId: string
) {
  const { data: orderUser } = await admin
    .from('customer_order_users')
    .select('id, user_id')
    .eq('customer_id', customerId)
    .ilike('email', email)
    .eq('active', true)
    .maybeSingle()
  if (!orderUser) return
  if (orderUser.user_id && orderUser.user_id !== userId) return
  if (!orderUser.user_id) {
    await admin.from('customer_order_users').update({ user_id: userId }).eq('id', orderUser.id)
  }
}

// Ensures this dashboard customer can actually open a recovery link:
// portal access is customers.auth_user_id (see /customer), and some
// customers also have a customer_order_users row whose user_id starts
// null until first sign-in (see /order/login). customer_users is unused
// (0 rows, not wired into any real flow) so this never writes there.
// Linking is admin-initiated for one specific customer id - never a
// public email-match - and refuses to attach an auth account that
// already belongs to another customer, a referral partner, or an admin.
export async function generateCustomerOneTimeLoginLink(
  admin: AdminClient,
  customerId: string,
  origin: string
): Promise<CustomerLoginLinkResult> {
  if (!customerId) return { success: false, message: 'Missing customer id.' }

  const { data: customer, error: customerErr } = await admin
    .from('customers')
    .select('id, email, auth_user_id')
    .eq('id', customerId)
    .maybeSingle()
  if (customerErr) return { success: false, message: `Could not load customer: ${customerErr.message}` }
  if (!customer) return { success: false, message: 'Customer not found.' }

  const email = customer.email ? normalizeEmail(customer.email) : ''
  if (!email) return { success: false, message: NO_EMAIL_MESSAGE }

  let authUserId = (customer.auth_user_id as string | null) || null
  let loginEmail = email

  if (authUserId) {
    const { data: existing, error: existingErr } = await admin.auth.admin.getUserById(authUserId)
    if (existingErr || !existing.user) {
      authUserId = null
    } else {
      if (await authUserIsAdmin(admin, existing.user.id)) {
        return { success: false, message: 'That login belongs to an admin account and cannot be used here.' }
      }
      loginEmail = existing.user.email ? normalizeEmail(existing.user.email) : email
    }
  }

  if (!authUserId) {
    const { data: createData, error: createErr } = await admin.auth.admin.createUser({
      email,
      password: generateDefaultPassword(),
      email_confirm: true,
    })

    if (createData?.user?.id) {
      authUserId = createData.user.id
    } else {
      const alreadyRegistered = !!createErr && /already|registered|exists/i.test(createErr.message)
      if (!alreadyRegistered) {
        return { success: false, message: `Could not create login: ${createErr?.message || 'unknown error'}` }
      }
      const found = await findAuthUserByEmail(admin, email)
      if (found.error) return { success: false, message: `Could not look up existing login: ${found.error}` }
      if (!found.user) {
        return { success: false, message: 'A login already exists for that email, but it could not be loaded.' }
      }
      authUserId = found.user.id
      loginEmail = found.user.email ? normalizeEmail(found.user.email) : email
    }

    if (await authUserIsAdmin(admin, authUserId)) {
      return { success: false, message: 'That email belongs to an admin account and cannot be used here.' }
    }
    if (await authUserOwnedElsewhere(admin, authUserId, customerId)) {
      return { success: false, message: 'That email is already linked to a different account.' }
    }

    const { error: linkErr } = await admin
      .from('customers')
      .update({ auth_user_id: authUserId, email })
      .eq('id', customerId)
    if (linkErr) {
      return { success: false, message: `Could not link login to this customer: ${linkErr.message}` }
    }
  }

  await ensureOrderUserLinked(admin, customerId, email, authUserId)

  // Recovery (not magiclink) so a locked-out customer is signed in AND
  // lands on /reset-password, where they can set a new password before
  // continuing to /customer. generateLink never sends email - the admin
  // copies the URL - and every call mints a fresh one-time token.
  const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent('/reset-password')}`
  const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
    type: 'recovery',
    email: loginEmail,
    options: { redirectTo },
  })
  if (linkError || !linkData?.properties) {
    return { success: false, message: `Could not generate login link: ${linkError?.message || 'unknown error'}` }
  }

  const hashedToken = linkData.properties.hashed_token
  const url = hashedToken
    ? buildCustomerLoginCallbackUrl(origin, hashedToken)
    : linkData.properties.action_link
  if (!url) return { success: false, message: 'Login link was generated without a URL.' }

  return { success: true, url }
}

export { NO_EMAIL_MESSAGE }
