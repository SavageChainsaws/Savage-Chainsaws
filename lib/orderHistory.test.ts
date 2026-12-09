import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildDraftInvoiceContent,
  captureOrderHistory,
  customerFacingDescription,
  groupOrdersByCustomer,
  historyLinesFromPartsAndLabor,
  historyLinesFromStoredInvoiceItems,
  isHiddenUnsentDraft,
  prepareReorderDraft,
  searchOrders,
  type CaptureOrderInput,
  type HistoryLine,
  type OrderHistoryStore,
} from './orderHistory'

const sc0049 = [
  { description: '1144 020 1202 - CYLINDER W/ PISTON', amount: 398 },
  { description: 'BPMR7A spark plug', amount: 9 },
  { description: 'Replace Cylinder And Piston (STLA)', amount: 100.2 },
  { description: 'FL Sales Tax (6.5%)', amount: 39.92 },
  { description: 'Card Processing Fee (3%)', amount: 19.62 },
]

describe('historyLinesFromStoredInvoiceItems', () => {
  it('keeps parts and labor and drops tax, card fee, and referral lines', () => {
    const lines = historyLinesFromStoredInvoiceItems([
      ...sc0049,
      { description: 'Referral Discount (10%)', amount: -10 },
      { description: 'Priority Fee', amount: 25 },
    ])
    expect(lines.map(line => line.productName)).toEqual([
      'CYLINDER W/ PISTON',
      'spark plug',
      'Replace Cylinder And Piston',
    ])
    expect(lines[0]).toMatchObject({ partNumber: '1144 020 1202', quantity: 1, unitPrice: 398, kind: 'part' })
    expect(lines[1]).toMatchObject({ partNumber: 'BPMR7A', kind: 'part', unitPrice: 9 })
    expect(lines[2]).toMatchObject({ kind: 'labor', partNumber: null, unitPrice: 100.2 })
  })

  it('recovers quantity and unit price from a flattened xN line', () => {
    const lines = historyLinesFromStoredInvoiceItems([
      { description: 'Chain .325 .050 81DL x2', amount: 45.98 },
    ])
    expect(lines).toEqual([
      {
        productName: 'Chain .325 .050 81DL',
        partNumber: null,
        oemPartNumber: null,
        quantity: 2,
        unitPrice: 22.99,
        kind: 'part',
      },
    ])
  })

  it('stores a matched sku beside the product name instead of inside it', () => {
    const lines = historyLinesFromStoredInvoiceItems([
      { description: 'Guide bar', amount: 38.99, sku: '35-9722320' },
    ])
    expect(lines[0].productName).toBe('Guide bar')
    expect(lines[0].partNumber).toBe('35-9722320')
    expect(lines[0].productName).not.toContain('35-9722320')
  })
})

describe('historyLinesFromPartsAndLabor', () => {
  it('keeps the typed name, quantity, and unit price, with the part number separate', () => {
    const lines = historyLinesFromPartsAndLabor({
      parts: [{ description: 'Chain .325 .050 81DL', quantity: 2, unitPrice: 22.99, partNumber: '34-7324081' }],
      labor: [{ description: 'Tune Up', amount: 45 }],
    })
    expect(lines[0]).toMatchObject({
      productName: 'Chain .325 .050 81DL',
      partNumber: '34-7324081',
      quantity: 2,
      unitPrice: 22.99,
      kind: 'part',
    })
    expect(lines[0].productName).not.toContain('34-7324081')
    expect(lines[1]).toMatchObject({ productName: 'Tune Up', kind: 'labor', quantity: 1, unitPrice: 45 })
  })
})

describe('search and grouping', () => {
  const orders = [
    {
      customerId: 'deangelo',
      customerName: "DeAngelo's Land Service",
      orderedAt: '2026-12-09T16:00:00Z',
      reference: 'SC-0061',
      lines: [
        { productName: 'Chain .325 .050 81DL', partNumber: '34-7324081', oemPartNumber: null },
        { productName: 'Throw Line Kit', partNumber: '43-17360', oemPartNumber: 'ROT-THROWKIT12' },
      ],
    },
    {
      customerId: 'other',
      customerName: 'Reliable Lawn Services',
      orderedAt: '2026-11-01T00:00:00Z',
      reference: 'SC-0055',
      lines: [{ productName: 'Mower blade', partNumber: '9212114', oemPartNumber: null }],
    },
  ]

  it('matches D\'Angelo, DeAngelo, a product, and a part number', () => {
    expect(searchOrders(orders, "D'Angelo")).toHaveLength(1)
    expect(searchOrders(orders, 'dangelo')).toHaveLength(1)
    expect(searchOrders(orders, 'throw line')).toHaveLength(1)
    expect(searchOrders(orders, '7324081')).toHaveLength(1)
    expect(searchOrders(orders, 'ROT-THROWKIT12')).toHaveLength(1)
    expect(searchOrders(orders, 'reliable')).toHaveLength(1)
    expect(searchOrders(orders, 'no-such-part')).toHaveLength(0)
  })

  it('groups by customer with the most recent order first', () => {
    const groups = groupOrdersByCustomer([
      { ...orders[1], orderedAt: '2026-12-10T00:00:00Z' },
      orders[0],
      { ...orders[0], orderedAt: '2026-09-21T00:00:00Z', reference: 'SC-0013' },
    ])
    expect(groups.map(group => group.customerName)).toEqual([
      'Reliable Lawn Services',
      "DeAngelo's Land Service",
    ])
    expect(groups[1].orders.map(order => order.reference)).toEqual(['SC-0061', 'SC-0013'])
  })
})

describe('reorder draft pre-fill', () => {
  const chain = {
    description: 'Chain .325 .050 81DL',
    quantity: 2,
    unitPrice: 22.99,
    partNumber: '34-7324081',
    oemPartNumber: null,
    kind: 'part' as const,
  }

  it('strips part numbers and the supplier name from the customer-facing description', () => {
    expect(customerFacingDescription('ROTARY BAR & CHAIN OIL', '33-15091', null)).toBe('BAR & CHAIN OIL')
    expect(customerFacingDescription('34-7324081 - Chain .325 .050 81DL', '34-7324081', null)).toBe('Chain .325 .050 81DL')
    expect(customerFacingDescription('Notch Quick Cinch Chainsaw Lanyard', '43-17742', 'NQCCL-17MM')).toBe(
      'Notch Quick Cinch Chainsaw Lanyard'
    )
  })

  it('refuses to guess a missing price and keeps an edited price and quantity', () => {
    const missing = prepareReorderDraft([{ ...chain, unitPrice: null }])
    expect(missing.ok).toBe(false)

    const edited = prepareReorderDraft([{ ...chain, quantity: 4, unitPrice: 20 }])
    expect(edited.ok).toBe(true)
    if (!edited.ok) return
    expect(edited.lines[0]).toMatchObject({ description: 'Chain .325 .050 81DL', quantity: 4, unitPrice: 20, amount: 80 })
    expect(edited.lines[0].description).not.toContain('34-7324081')
  })

  it('builds a draft invoice only: no card fee, no payment link, no part number on the lines', () => {
    const prepared = prepareReorderDraft([
      chain,
      {
        description: 'Check Unit',
        quantity: 1,
        unitPrice: 75.15,
        partNumber: null,
        oemPartNumber: null,
        kind: 'labor',
      },
    ])
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    const draft = buildDraftInvoiceContent(prepared.lines, 6.5)
    expect(draft.status).toBe('draft')
    expect(draft.sentAt).toBeNull()
    expect(draft.pdfUrl).toBeNull()
    expect(draft.stripePaymentLinkUrl).toBeNull()
    expect(draft.squarePaymentLinkUrl).toBeNull()
    expect(draft.cardSurchargeAmount).toBe(0)
    expect(draft.lineItems.map(line => line.description)).toEqual([
      'Chain .325 .050 81DL x2',
      'Check Unit (STLA)',
      'FL Sales Tax (6.5%)',
    ])
    expect(draft.lineItems.some(line => /34-7324081|rotary/i.test(line.description))).toBe(false)
    expect(draft.lineItems[0].amount).toBe(45.98)
  })

  it('does not tax a labor-only reorder', () => {
    const prepared = prepareReorderDraft([
      { description: 'Check Unit', quantity: 1, unitPrice: 75.15, partNumber: null, oemPartNumber: null, kind: 'labor' },
    ])
    expect(prepared.ok).toBe(true)
    if (!prepared.ok) return
    const draft = buildDraftInvoiceContent(prepared.lines, 6.5)
    expect(draft.laborType).toBe('NTSTLA')
    expect(draft.salesTaxAmount).toBe(0)
    expect(draft.lineItems.map(line => line.description)).toEqual(['Check Unit (NTSTLA)'])
    expect(draft.amount).toBe(75.15)
  })
})

describe('isHiddenUnsentDraft', () => {
  it('hides a reorder draft and leaves an existing draft that already has a PDF', () => {
    expect(isHiddenUnsentDraft({ status: 'draft', pdf_url: null, sent_at: null, paid_at: null })).toBe(true)
    expect(isHiddenUnsentDraft({ status: 'draft', pdf_url: 'https://example/sc-0054.pdf', sent_at: null, paid_at: null })).toBe(false)
    expect(isHiddenUnsentDraft({ status: 'draft', pdf_url: null, sent_at: null, paid_at: '2026-11-13T00:00:00Z' })).toBe(false)
    expect(isHiddenUnsentDraft({ status: 'sent', pdf_url: null, sent_at: '2026-11-13T00:00:00Z', paid_at: null })).toBe(false)
  })
})

describe('captureOrderHistory', () => {
  function memoryStore(seed: { id: string; reference: string; invoiceId: string | null; lines: HistoryLine[] }[] = []) {
    const orders = seed.map(order => ({ ...order, lines: [...order.lines] }))
    const store: OrderHistoryStore = {
      async findByInvoiceId(invoiceId) {
        const found = orders.find(order => order.invoiceId === invoiceId)
        return found ? { id: found.id, invoiceId: found.invoiceId } : null
      },
      async findByReference(reference) {
        const found = orders.find(order => order.reference === reference)
        return found ? { id: found.id, invoiceId: found.invoiceId } : null
      },
      async linkInvoice(orderId, invoiceId) {
        const found = orders.find(order => order.id === orderId)
        if (!found) return { error: 'missing' }
        found.invoiceId = invoiceId
        return {}
      },
      async insertOrder(input) {
        if (orders.some(order => order.reference === input.reference || order.invoiceId === input.invoiceId)) {
          return {}
        }
        orders.push({
          id: `order-${orders.length + 1}`,
          reference: input.reference,
          invoiceId: input.invoiceId,
          lines: input.lines,
        })
        return {}
      },
    }
    return { orders, store }
  }

  const input: CaptureOrderInput = {
    customerId: 'cust',
    customerName: "DeAngelo's Land Service",
    orderedAt: '2026-12-09T16:00:00Z',
    reference: 'SC-0062',
    invoiceId: 'inv-62',
    lines: [
      {
        productName: 'Chain .325 .050 81DL',
        partNumber: '34-7324081',
        oemPartNumber: null,
        quantity: 2,
        unitPrice: 22.99,
        kind: 'part',
      },
    ],
  }

  it('inserts once and does not insert again for the same invoice', async () => {
    const { orders, store } = memoryStore()
    const first = await captureOrderHistory(store, input)
    const second = await captureOrderHistory(store, input)
    expect(first).toEqual({ captured: true, linked: false })
    expect(second).toEqual({ captured: false, linked: false })
    expect(orders).toHaveLength(1)
    expect(orders[0].lines[0].partNumber).toBe('34-7324081')
    expect(orders[0].lines[0].productName).not.toContain('34-7324081')
  })

  it('links a seeded order with the same reference instead of copying its lines', async () => {
    const { orders, store } = memoryStore([
      {
        id: 'seed-61',
        reference: 'SC-0061',
        invoiceId: null,
        lines: [
          {
            productName: '20" Bar .325 .050 81DL',
            partNumber: '35-9722320',
            oemPartNumber: null,
            quantity: 1,
            unitPrice: 38.99,
            kind: 'part',
          },
        ],
      },
    ])
    const result = await captureOrderHistory(store, { ...input, reference: 'SC-0061', invoiceId: 'inv-61' })
    expect(result).toEqual({ captured: false, linked: true })
    expect(orders).toHaveLength(1)
    expect(orders[0].invoiceId).toBe('inv-61')
    expect(orders[0].lines).toHaveLength(1)
  })
})

describe('D\'Angelo seed', () => {
  const json = JSON.parse(readFileSync(path.join(process.cwd(), 'supabase/seeds/deangelo-order-history.json'), 'utf8')) as {
    customer_email: string
    orders: {
      reference: string
      source: string
      supplier: string | null
      lines: { product_name: string; part_number: string | null; quantity: number; unit_price: number | null; line_kind: string }[]
    }[]
  }
  const migration = readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261209143000_customer_order_history.sql'),
    'utf8'
  )

  it('is the same payload embedded in the migration, and the migration does not write invoices', () => {
    const match = migration.match(/\$deangelo_seed\$([\s\S]*)\$deangelo_seed\$/)
    expect(match).not.toBeNull()
    expect(JSON.parse(match?.[1] || '')).toEqual(json)
    expect(migration).not.toMatch(/insert into public\.invoices/i)
    expect(migration).not.toMatch(/update public\.invoices/i)
    expect(migration).not.toMatch(/delete from public\.invoices/i)
  })

  it('covers the shop invoices, SC-0061 customer prices, and the earlier Rotary order with unknown prices', () => {
    const byRef = Object.fromEntries(json.orders.map(order => [order.reference, order]))
    expect(json.customer_email).toBe('anthony@landtree.us')
    expect(Object.keys(byRef).sort()).toEqual([
      'Rotary-7315994',
      'SC-0013',
      'SC-0016',
      'SC-0024',
      'SC-0046',
      'SC-0047',
      'SC-0048',
      'SC-0049',
      'SC-0050',
      'SC-0061',
    ])

    const sc0061 = byRef['SC-0061']
    expect(sc0061.lines).toHaveLength(9)
    expect(sc0061.supplier).toBe('Rotary')
    const bar = sc0061.lines[0]
    expect(bar).toMatchObject({ product_name: '20" Bar .325 .050 81DL', part_number: '35-9722320', quantity: 1, unit_price: 38.99 })
    const chain = sc0061.lines.find(line => line.part_number === '34-7324081')
    expect(chain).toMatchObject({ quantity: 2, unit_price: 22.99 })
    const missingPart = sc0061.lines.find(line => line.product_name === 'Chain 3/8 LP .050 55DL')
    expect(missingPart).toMatchObject({ part_number: null, quantity: 2, unit_price: 15.65 })
    expect(sc0061.lines.some(line => line.part_number === '34-7224055' || line.part_number === '50-8040')).toBe(false)
    const subtotal = sc0061.lines.reduce((sum, line) => sum + (line.unit_price || 0) * line.quantity, 0)
    expect(Math.round(subtotal * 100) / 100).toBe(571.76)

    const rotary = byRef['Rotary-7315994']
    expect(rotary.lines).toHaveLength(21)
    expect(rotary.lines.every(line => line.unit_price == null)).toBe(true)
    expect(rotary.lines.find(line => line.part_number === '34-7224055')?.quantity).toBe(2)
    expect(rotary.lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(53)

    const lineCount = json.orders.reduce((sum, order) => sum + order.lines.length, 0)
    expect(lineCount).toBe(52)
    for (const order of json.orders) {
      for (const line of order.lines) {
        expect(line.product_name).not.toMatch(/\brotary\b/i)
        if (line.part_number) expect(line.product_name).not.toContain(line.part_number)
      }
    }
    expect(migration).not.toContain('4664867')
  })
})

describe('reorder action stays a draft', () => {
  const source = readFileSync(path.join(process.cwd(), 'app/actions/reorderDraft.ts'), 'utf8')

  it('does not import send, payment, or PDF code, and saves status draft', () => {
    expect(source).toMatch(/status:\s*'draft'/)
    expect(source).not.toMatch(/sendInvoiceEmail|stripe|square|resend|web-push|paymentLinks|renderInvoicePdf/)
    expect(source).not.toMatch(/pdf_url|sent_at|stripe_payment_link_url|square_payment_link_url/)
  })
})
