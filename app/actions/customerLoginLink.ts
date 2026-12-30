'use server'

import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { getSessionInfo } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { generateCustomerOneTimeLoginLink, type CustomerLoginLinkResult } from '@/lib/customerLoginLink'

async function requestOrigin(): Promise<string> {
  const headersList = await headers()
  const host = headersList.get('x-forwarded-host') || headersList.get('host')
  const proto = headersList.get('x-forwarded-proto') || (host?.includes('localhost') ? 'http' : 'https')
  if (!host) return 'https://app.savagechainsaws.com'
  return `${proto}://${host}`
}

// Admin-only: returns a brand-new one-time recovery URL for this customer
// so Jesse can text it when they are locked out or need to set a password.
// The service-role client never leaves the server, and a non-admin caller
// is rejected before any customer lookup or generateLink call.
export async function generateCustomerOneTimeLoginLinkAction(
  customerId: string
): Promise<CustomerLoginLinkResult> {
  const { isAdmin } = await getSessionInfo()
  if (!isAdmin) throw new Error('Not authorized')

  const admin = createAdminClient()
  if (!admin) {
    return { success: false, message: 'SUPABASE_SERVICE_ROLE_KEY is not configured yet - cannot generate login links.' }
  }

  const result = await generateCustomerOneTimeLoginLink(admin, customerId, await requestOrigin())
  if (result.success) revalidatePath('/')
  return result
}
