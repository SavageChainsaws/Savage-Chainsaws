import { NextRequest, NextResponse } from 'next/server'
import { withInvoiceBotAuth } from '@/lib/bot/sharedKeyAuth'

// GET /api/bot/customers?search=<name> - name lookup for App Bot/Stem to
// resolve a customer before creating or editing an invoice. Read-only and
// intentionally thin: no create/match-confidence machinery like App Bot's
// own customer-creation endpoint (app/api/bot/app/customers/route.ts) -
// this is just "find the customer_id for an invoice call", not a second way
// to enter new customers into the system.
export async function GET(request: NextRequest) {
  return withInvoiceBotAuth(request, 'GET /api/bot/customers', async ({ admin }) => {
    const search = (new URL(request.url).searchParams.get('search') || '').trim()
    if (!search) {
      return NextResponse.json({ error: 'Missing search query param' }, { status: 400 })
    }

    const { data, error } = await admin
      .from('customers')
      .select('id, name, email, phone, business_name, address')
      .ilike('name', `%${search}%`)
      .order('name')
      .limit(20)

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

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
