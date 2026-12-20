import { describe, it, expect } from 'vitest'
import { buildOrderNotifyEmail, buildFlaggedOrderNotifyEmail, renderLineFlagMessages, buildOrderPushPayload, buildFlaggedOrderPushPayload } from './orderNotify'
import type { LineFlag } from './anomaly'

const baseInput = {
  requestNumber: 'OR-0007',
  customerName: "DeAngelo's Land Service",
  submittedBy: "D'Angelo - fleet buyer Mike",
  lines: [{ sku: 'CR-001', name: 'Climbing rope', qty: 2, unitPrice: 24.99, lineTotal: 49.98 }],
  subtotal: 49.98,
  taxRate: 6.5,
  tax: 3.25,
  total: 53.23,
  customerNotes: null,
  detailUrl: 'https://app.savagechainsaws.com/order-requests/abc',
}

describe('buildOrderNotifyEmail', () => {
  it('includes the request number, customer, and totals', () => {
    const { subject, html } = buildOrderNotifyEmail(baseInput)
    expect(subject).toContain('OR-0007')
    expect(subject).toContain('$53.23')
    expect(html).toContain('CR-001')
    expect(html).toContain('49.98')
  })

  it('escapes customer-supplied text (notes, submittedBy) so it can never inject HTML', () => {
    const malicious = { ...baseInput, customerNotes: '<script>alert(1)</script>', submittedBy: '<img src=x onerror=alert(1)>' }
    const { html } = buildOrderNotifyEmail(malicious)
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;script&gt;')
  })

  it('omits the notes paragraph entirely when there are no notes', () => {
    const { html } = buildOrderNotifyEmail(baseInput)
    expect(html).not.toContain('Customer notes')
  })

  it('never prints $0.00 for a price === 0 line and excludes it from the subtotal', () => {
    const { subject, html } = buildOrderNotifyEmail({
      ...baseInput,
      lines: [
        { sku: 'CR-001', name: 'Climbing rope', qty: 2, unitPrice: 24.99, lineTotal: 49.98 },
        { sku: 'MT-043', name: 'Quote item', qty: 1, unitPrice: 0, lineTotal: 0, notes: 'Prices and quantities upon request.' },
      ],
      subtotal: 49.98,
      tax: 3.25,
      total: 53.23,
    })
    expect(html).not.toContain('$0.00')
    expect(html).toContain('Prices and quantities upon request.')
    expect(html).toContain('Quote on request')
    expect(html).toContain('$49.98 (+ quoted items)')
    expect(subject).toContain('+ quoted items')
  })

  it('shows Quoted on request when every line is price === 0', () => {
    const { subject, html } = buildOrderNotifyEmail({
      ...baseInput,
      lines: [{ sku: 'MT-043', name: 'Quote item', qty: 2, unitPrice: 0, lineTotal: 0 }],
      subtotal: 0,
      tax: 0,
      total: 0,
    })
    expect(html).toContain('Price upon request')
    expect(html).toContain('Quote on request')
    expect(html).toContain('Quoted on request')
    expect(html).not.toContain('$0.00')
    expect(subject).toContain('Quoted on request')
    expect(subject).not.toContain('$0.00')
  })

  it('labels quote-on-request upgrade lines without inventing a price', () => {
    const { subject, html } = buildOrderNotifyEmail({
      ...baseInput,
      lines: [{ sku: 'UPG-abc123', name: 'Felling dogs (MS 261)', qty: 1, unitPrice: 0, lineTotal: 0, quoteOnRequest: true }],
      subtotal: 0,
      tax: 0,
      total: 0,
    })
    expect(subject).toContain('Quoted on request')
    expect(html).toContain('Quote on request')
    expect(html).toContain('Quoted on request')
    expect(html).not.toContain('$0.00')
  })
})

describe('buildFlaggedOrderNotifyEmail', () => {
  it('prefixes the subject with "Double-check:" and lists reasons', () => {
    const { subject, html } = buildFlaggedOrderNotifyEmail({
      ...baseInput,
      lineFlagMessages: ['Climbing rope: ordered 30, usually orders 1-3 (SKU CR-001)'],
      orderFlagReasons: ['Order total $900.00 is far above usual'],
    })
    expect(subject).toMatch(/^Double-check:/)
    expect(html).toContain('usually orders 1-3')
    expect(html).toContain('far above usual')
  })
})

describe('renderLineFlagMessages', () => {
  it('flattens a lineFlags map into admin-readable strings including the SKU', () => {
    const flags: LineFlag[] = [{ rule: 'qty_spike', message: 'Climbing rope: ordered 30, usually orders 1-3', observedQty: 30, threshold: 9, history: [1, 2, 3] }]
    const messages = renderLineFlagMessages(new Map([['CR-001', flags]]))
    expect(messages).toEqual(['Climbing rope: ordered 30, usually orders 1-3 (SKU CR-001)'])
  })
})

describe('push payloads', () => {
  it('never include customer-supplied text, only the request number and customer name', () => {
    expect(buildOrderPushPayload('OR-0007', "DeAngelo's")).toEqual({ title: 'New order request', body: "OR-0007 (DeAngelo's)" })
    expect(buildFlaggedOrderPushPayload('OR-0007', "DeAngelo's")).toEqual({ title: 'Double-check: order request', body: "OR-0007 (DeAngelo's)" })
  })
})
