import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: vi.fn() }))

// renderAndUploadInvoicePdf does a real @react-pdf/renderer render + a
// Storage upload - neither is the point of this test (the route's own
// validation/RPC-error-mapping logic is), so it's stubbed out. The rest of
// the module (classifyStoredLineItems etc.) stays real.
vi.mock('@/lib/bot/invoiceService', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/bot/invoiceService')>()
  return {
    ...actual,
    renderAndUploadInvoicePdf: vi.fn().mockResolvedValue({ pdfUrl: 'https://example.com/fake.pdf', error: null }),
    loadPdfContext: vi.fn().mockResolvedValue({ customer: { name: 'Test Customer', email: null, phone: null, logoUrl: null, brandColor: null }, unit: null }),
  }
})

const INVOICE = {
  id: 'inv-1',
  invoice_number: 'SC-0099',
  unit_id: null,
  customer_id: 'cust-1',
  customer_name: 'Test Customer',
  customer_email: null,
  unit_model: null,
  unit_serial: null,
  amount: 100,
  line_items: [{ description: 'Oil filter', amount: 100 }],
  notes: null,
  created_at: '2026-01-01T00:00:00.000Z',
}

function makeFakeAdmin(opts: { rpcResult?: unknown; rpcError?: { message: string; code?: string } | null; invoice?: Record<string, unknown> | null }) {
  const rpc = vi.fn(async () => ({
    data: opts.rpcError ? null : [opts.rpcResult],
    error: opts.rpcError ?? null,
  }))
  const admin = {
    from: vi.fn((table: string) => {
      if (table === 'invoices') {
        return { select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(async () => ({ data: opts.invoice !== undefined ? opts.invoice : INVOICE, error: null })) })) })) }
      }
      if (table === 'invoice_payments') {
        return { select: vi.fn(() => ({ eq: vi.fn(() => ({ order: vi.fn(async () => ({ data: [] })) })) })) }
      }
      if (table === 'bot_audit_log') {
        return {
          insert: vi.fn(async () => ({ error: null })),
          select: vi.fn(() => ({ eq: vi.fn(() => ({ neq: vi.fn(() => ({ gte: vi.fn(async () => ({ count: 0 })) })) })) })),
        }
      }
      throw new Error(`Unexpected table in test fake: ${table}`)
    }),
    rpc,
  }
  return { admin, rpc }
}

describe('POST /api/bot/invoices/:number/payments', () => {
  const originalKey = process.env.BOT_API_KEY

  beforeEach(() => {
    vi.resetModules()
    process.env.BOT_API_KEY = 'test-key'
  })

  afterEach(() => {
    process.env.BOT_API_KEY = originalKey
  })

  async function post(body: unknown, adminOverrides: Parameters<typeof makeFakeAdmin>[0] = {}, headers: Record<string, string> = {}) {
    const { createAdminClient } = await import('@/lib/supabase/admin')
    const { admin, rpc } = makeFakeAdmin(adminOverrides)
    ;(createAdminClient as ReturnType<typeof vi.fn>).mockReturnValue(admin)
    const { POST } = await import('./route')
    const request = new Request('http://x/api/bot/invoices/SC-0099/payments', {
      method: 'POST',
      headers: { authorization: 'Bearer test-key', 'x-bot-caller': 'app_bot', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
    const res = await POST(request as never, { params: Promise.resolve({ number: 'SC-0099' }) })
    const json = await res.json()
    return { res, json, rpc }
  }

  it('rejects a zero amount without calling the RPC', async () => {
    const { res, rpc } = await post({ amount: 0, method: 'Cash', date: '2026-01-05' })
    expect(res.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects a negative amount without calling the RPC', async () => {
    const { res, rpc } = await post({ amount: -20, method: 'Cash', date: '2026-01-05' })
    expect(res.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects an amount with more than 2 decimal places without calling the RPC', async () => {
    const { res, rpc } = await post({ amount: 19.999, method: 'Cash', date: '2026-01-05' })
    expect(res.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects an invalid payment method', async () => {
    const { res, rpc } = await post({ amount: 20, method: 'Venmo', date: '2026-01-05' })
    expect(res.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects a non-ISO date', async () => {
    const { res, rpc } = await post({ amount: 20, method: 'Cash', date: '01/05/2026' })
    expect(res.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('maps amount_exceeds_balance to a 409 with the balance surfaced, when allow_overpayment is not set', async () => {
    const { res, json } = await post(
      { amount: 500, method: 'Cash', date: '2026-01-05' },
      { rpcError: { message: 'amount_exceeds_balance:100' } }
    )
    expect(res.status).toBe(409)
    expect(json.error).toMatch(/100\.00/)
  })

  it('maps duplicate_payment to a 409', async () => {
    const { res, json } = await post({ amount: 20, method: 'Cash', date: '2026-01-05' }, { rpcError: { message: 'duplicate_payment' } })
    expect(res.status).toBe(409)
    expect(json.error).toMatch(/already recorded/)
  })

  it('maps invoice_already_paid to a 409', async () => {
    const { res } = await post({ amount: 20, method: 'Cash', date: '2026-01-05' }, { rpcError: { message: 'invoice_already_paid' } })
    expect(res.status).toBe(409)
  })

  it('maps invoice_archived to a 409', async () => {
    const { res } = await post({ amount: 20, method: 'Cash', date: '2026-01-05' }, { rpcError: { message: 'invoice_archived' } })
    expect(res.status).toBe(409)
  })

  it('surfaces a clear 500 (not a cryptic Postgres error) when the migration adding the RPC has not been applied yet', async () => {
    const { res, json } = await post(
      { amount: 20, method: 'Cash', date: '2026-01-05' },
      { rpcError: { message: 'function record_invoice_payment(uuid, numeric, text, date, text, text, text, boolean, boolean) does not exist', code: '42883' } }
    )
    expect(res.status).toBe(500)
    expect(json.error).toMatch(/migration/)
  })

  it('on success, returns the true balance and marks paid once it reaches $0', async () => {
    const { res, json } = await post(
      { amount: 100, method: 'Cash', date: '2026-01-05' },
      { rpcResult: { payment_id: 'pay-1', amount: 100, balance: 0, paid: true, replayed: false } }
    )
    expect(res.status).toBe(201)
    expect(json.balance).toBe(0)
    expect(json.paid).toBe(true)
  })

  it('on success with a positive remaining balance, paid stays false', async () => {
    const { res, json } = await post(
      { amount: 40, method: 'Cash', date: '2026-01-05' },
      { rpcResult: { payment_id: 'pay-2', amount: 40, balance: 60, paid: false, replayed: false } }
    )
    expect(res.status).toBe(201)
    expect(json.balance).toBe(60)
    expect(json.paid).toBe(false)
  })

  it('returns 200 + Idempotent-Replay when the RPC reports a replay', async () => {
    const { res, json } = await post(
      { amount: 100, method: 'Cash', date: '2026-01-05' },
      { rpcResult: { payment_id: 'pay-1', amount: 100, balance: 0, paid: true, replayed: true } },
      { 'Idempotency-Key': 'retry-1' }
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Idempotent-Replay')).toBe('true')
    expect(json.replayed).toBe(true)
  })

  it('404s when the invoice does not exist', async () => {
    const { res } = await post({ amount: 20, method: 'Cash', date: '2026-01-05' }, { invoice: null })
    expect(res.status).toBe(404)
  })
})
