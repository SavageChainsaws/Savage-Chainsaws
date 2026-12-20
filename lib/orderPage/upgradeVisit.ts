import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { getSessionInfo } from '@/lib/supabase/server'
import { parseOrderPagePath } from './linkCode'
import { resolveLinkAccess } from './orderAccess'
import {
  isPublicRateLimited,
  recordPublicRateLimitHit,
  FAILED_CODE_LOOKUP_BUCKET,
  FAILED_CODE_LOOKUP_LIMIT,
  FAILED_CODE_LOOKUP_WINDOW_MINUTES,
} from './publicRateLimit'
import { parseUpgradeReturnPath } from './upgradeReturnPath'
import type { OrderAccessInput } from '@/app/actions/orderSubmit'

export type UpgradeVisitContext = {
  returnPath: string | null
  access: OrderAccessInput | null
  customerName: string | null
}

export async function resolveUpgradeVisit(from: unknown): Promise<UpgradeVisitContext> {
  const returnPath = parseUpgradeReturnPath(from)
  if (!returnPath) return { returnPath: null, access: null, customerName: null }

  if (returnPath === '/order') {
    const { user, isAdmin, orderUser } = await getSessionInfo()
    if (!user || isAdmin) return { returnPath, access: null, customerName: null }
    const admin = createAdminClient()
    if (!admin) return { returnPath, access: null, customerName: null }
    if (orderUser) {
      const { data: customer } = await admin.from('customers').select('name').eq('id', orderUser.customerId).maybeSingle()
      return {
        returnPath,
        access: { kind: 'order_user', orderUserId: orderUser.id },
        customerName: customer?.name || 'Your account',
      }
    }
    const { data: customer } = await admin.from('customers').select('id, name').eq('auth_user_id', user.id).maybeSingle()
    if (!customer) return { returnPath, access: null, customerName: null }
    return { returnPath, access: { kind: 'portal' }, customerName: customer.name }
  }

  const admin = createAdminClient()
  if (!admin) return { returnPath, access: null, customerName: null }
  const segment = returnPath.slice('/order/'.length)
  const parsed = parseOrderPagePath(segment)
  const access = parsed ? await resolveLinkAccess(admin, parsed.code) : null
  if (!access) {
    const headersList = await headers()
    const ip = (headersList.get('x-forwarded-for') || 'unknown').split(',')[0]!.trim()
    const limited = await isPublicRateLimited(admin, FAILED_CODE_LOOKUP_BUCKET, ip, FAILED_CODE_LOOKUP_LIMIT, FAILED_CODE_LOOKUP_WINDOW_MINUTES)
    await recordPublicRateLimitHit(admin, FAILED_CODE_LOOKUP_BUCKET, ip)
    if (limited) await new Promise((resolve) => setTimeout(resolve, 2000))
    return { returnPath: null, access: null, customerName: null }
  }

  return {
    returnPath,
    access: { kind: 'link', linkId: access.linkId },
    customerName: access.customerName,
  }
}
