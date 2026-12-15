'use server'

import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  isPublicRateLimited,
  recordPublicRateLimitHit,
  ORDER_LOGIN_BUCKET,
  ORDER_LOGIN_LIMIT,
  ORDER_LOGIN_WINDOW_MINUTES,
} from '@/lib/orderPage/publicRateLimit'

type ActionState = { message: string } | null

// Always the exact same message, whether or not the email matches an
// active customer_order_users row, is rate-limited, or hits a transient
// auth-provider error - spec 3.5's explicit anti-enumeration requirement:
// this page can never be used to discover which emails are authorized.
const GENERIC_MESSAGE = 'If that email is authorized, a sign-in link is on its way. Check your email (and spam folder).'

// Public, unauthenticated action behind /order/login. Deliberately does
// its own lookup+gate server-side (admin/service-role client) rather than
// just calling the browser's signInWithOtp directly the way /customer/
// login does - that page can get away with shouldCreateUser: false
// because every customer already has an auth account from signup; an
// order-only user has none until their first sign-in (customer_order_
// users.user_id starts null - "filled when the user first signs in or is
// provisioned", spec 3.5), so this route has to decide whether to
// provision one, and only after confirming the email is actually an
// active order user - never from an unauthenticated client call alone.
export async function requestOrderLoginLinkAction(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get('email') || '').trim().toLowerCase()
  if (!email) return { message: 'Enter an email address.' }

  const admin = createAdminClient()
  if (!admin) return { message: 'Sign-in is not configured yet - contact Savage Chainsaws directly.' }

  const headersList = await headers()
  const ip = (headersList.get('x-forwarded-for') || 'unknown').split(',')[0]!.trim()
  if (await isPublicRateLimited(admin, ORDER_LOGIN_BUCKET, ip, ORDER_LOGIN_LIMIT, ORDER_LOGIN_WINDOW_MINUTES)) {
    return { message: GENERIC_MESSAGE }
  }
  await recordPublicRateLimitHit(admin, ORDER_LOGIN_BUCKET, ip)

  // ilike (no wildcards) is a case-insensitive exact match - the unique
  // index is on lower(email), but the stored value itself isn't forced to
  // lowercase, so a plain eq() could miss a mixed-case row.
  const { data: orderUserRow } = await admin
    .from('customer_order_users')
    .select('id, user_id')
    .ilike('email', email)
    .eq('active', true)
    .maybeSingle()

  if (!orderUserRow) return { message: GENERIC_MESSAGE }

  let userId = orderUserRow.user_id as string | null
  if (!userId) {
    const { data: createData, error: createErr } = await admin.auth.admin.createUser({ email, email_confirm: true })
    if (createErr || !createData.user) return { message: GENERIC_MESSAGE }
    userId = createData.user.id
    await admin.from('customer_order_users').update({ user_id: userId }).eq('id', orderUserRow.id)
  }

  // shouldCreateUser: false - the auth user is guaranteed to exist by this
  // point (just-provisioned above, or already had one), so this only ever
  // sends the email; it can never itself create an orphan auth account for
  // an arbitrary address, unlike calling signInWithOtp directly.
  await admin.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: 'https://app.savagechainsaws.com/auth/callback?next=/order',
      shouldCreateUser: false,
    },
  })

  return { message: GENERIC_MESSAGE }
}
