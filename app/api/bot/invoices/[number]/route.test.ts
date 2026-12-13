import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

const BASE_INVOICE = {
  id: 'inv-1',
  invoice_number: 'SC-0099',
  unit_id: null,
  customer_id: 'cust-1',
  customer_name: 'Test Customer',
  customer_email: null,
  unit_model: null,
  unit_serial: null,
  amount: 100,
  status: 'draft',
  line_items: [{ description: 'Oil filter', amount: 100 }],
  paid_at: null,
  paid_via: null,
  sent_at: null,
  archived_at: null,
  due_date: null,
  notes: 'existing note',
  created_at: '2026-01-01T00:00:00.000Z',
  square_payment_link_url: null,
  stripe_payment_link_url: null,
  invoice_payments: [],
}

function makeFakeAdmin(invoice: Record<string, unknown> | null) {
  const admin = {
    from: vi.fn((table: string) => {
      if (table === 'invoices') {
        return { select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(async () => ({ data: invoice, error: null })) })) })) }
      }
      if (table === 'bot_audit_log') {
        return {
          insert: vi.fn(async () => ({ error: null })),
          select: vi.fn(() => ({ eq: vi.fn(() => ({ neq: vi.fn(() => ({ gte: vi.fn(async () => ({ count: 0 })) })) })) })),
        }
      }
      throw new Error(`Unexpected table in test fake: ${table}`)
    }),
  }
  return admin
}

describe('PATCH /api/bot/invoices/:number', () => {
  const originalKey = process.env.BOT_API_KEY

  beforeEach(() => {
    vi.resetModules()
    process.env.BOT_API_KEY = 'test-key'
  })

  afterEach(() => {
    process.env.BOT_API_KEY = originalKey
  })

  async function patch(invoice: Record<string, unknown> | null, body: unknown) {
    const { createAdminClient } = await import('@/lib/supabase/admin')
    ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(makeFakeAdmin(invoice))
    const { PATCH } = await import('./route')
    const request = new Request('http://x/api/bot/invoices/SC-0099', {
      method: 'PATCH',
      headers: { authorization: 'Bearer test-key', 'x-bot-caller': 'app_bot', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const res = await PATCH(request as never, { params: Promise.resolve({ number: 'SC-0099' }) })
    const json = await res.json()
    return { res, json }
  }

  it('404s when the invoice does not exist', async () => {
    const { res } = await patch(null, { line_items: [{ description: 'Oil filter', unit_price: 10 }] })
    expect(res.status).toBe(404)
  })

  it('blocks editing once the invoice has been sent (sent_at set), even if status is still draft', async () => {
    const { res, json } = await patch({ ...BASE_INVOICE, sent_at: '2026-01-02T00:00:00.000Z' }, { line_items: [{ description: 'Oil filter', unit_price: 10 }] })
    expect(res.status).toBe(409)
    expect(json.error).toMatch(/draft/)
  })

  it('blocks editing once status is not draft (e.g. sent)', async () => {
    const { res } = await patch({ ...BASE_INVOICE, status: 'sent' }, { line_items: [{ description: 'Oil filter', unit_price: 10 }] })
    expect(res.status).toBe(409)
  })

  it('blocks editing a paid invoice', async () => {
    const { res } = await patch({ ...BASE_INVOICE, paid_at: '2026-01-02T00:00:00.000Z' }, { line_items: [{ description: 'Oil filter', unit_price: 10 }] })
    expect(res.status).toBe(409)
  })

  it('blocks editing an archived invoice', async () => {
    const { res } = await patch({ ...BASE_INVOICE, archived_at: '2026-01-02T00:00:00.000Z' }, { line_items: [{ description: 'Oil filter', unit_price: 10 }] })
    expect(res.status).toBe(409)
  })

  it('rejects a reserved line description on an otherwise-editable draft', async () => {
    const { res, json } = await patch(BASE_INVOICE, { line_items: [{ description: 'FL Sales Tax (6.5%)', unit_price: 10 }] })
    expect(res.status).toBe(400)
    expect(json.error).toMatch(/reserved/)
  })

  it('rejects invalid JSON bodies', async () => {
    const { createAdminClient } = await import('@/lib/supabase/admin')
    ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(makeFakeAdmin(BASE_INVOICE))
    const { PATCH } = await import('./route')
    const request = new Request('http://x/api/bot/invoices/SC-0099', {
      method: 'PATCH',
      headers: { authorization: 'Bearer test-key', 'x-bot-caller': 'app_bot', 'content-type': 'application/json' },
      body: 'not json',
    })
    const res = await PATCH(request as never, { params: Promise.resolve({ number: 'SC-0099' }) })
    expect(res.status).toBe(400)
  })
})
