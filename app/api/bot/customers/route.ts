import { NextRequest, NextResponse } from 'next/server'
import { withInvoiceBotAuth, jsonError, deniedError, auditLabel } from '@/lib/bot/sharedKeyAuth'
import { logBotAction } from '@/lib/bot/audit'
import { escapeLikePattern } from '@/lib/units'

const ENDPOINT = 'GET /api/bot/customers'

// GET /api/bot/customers?search=<name> - name lookup for App Bot/Stem to
// resolve a customer before creating or editing an invoice. Read-only and
// intentionally thin: no create/match-confidence machinery like App Bot's
// own customer-creation endpoint (app/api/bot/app/customers/route.ts) -
// this is just "find the customer_id for an invoice call", not a second way
// to enter new customers into the system. There is deliberately no POST
// here - see docs/bot-api.md.
export async function GET(request: NextRequest) {
  return withInvoiceBotAuth(request, ENDPOINT, async ({ admin, caller }) => {
    const search = (new URL(request.url).searchParams.get('search') || '').trim()
    if (!search) {
      return deniedError(admin, caller, { action: 'search_customers', endpoint: ENDPOINT, status: 400, error: 'Missing search query param', reason: 'missing_search' })
    }

    // ilike treats % and _ as wildcards - escaping makes this a real
    // substring search instead of one where a customer named e.g.
    // "O_Brien_Lawn" would match far more (or differently) than intended.
    const { data, error } = await admin
      .from('customers')
      .select('id, name, email, phone, business_name, address')
      .ilike('name', `%${escapeLikePattern(search)}%`)
      .order('name')
      .limit(20)

    if (error) return jsonError(500, error.message)

    await logBotAction(admin, { botName: auditLabel(caller), action: 'search_customers', endpoint: ENDPOINT, outcome: 'success', detail: { count: (data || []).length } })

    return NextResponse.json({
      customers: (data || []).map(c => ({
        id: c.id,
        name: c.name,
        email: c.email,
        phone: c.phone,
        business_name: c.business_name,
        address: c.address,
      })),
    })
  })
}
