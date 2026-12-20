import { escapeHtml } from '@/lib/text'
import type { LineFlag } from './anomaly'
import {
  formatCatalogItemPrice,
  formatOrderLineTotal,
  formatOrderSubtotal,
  isQuoteOnRequestPrice,
} from './pricing'

export type NotifyLine = {
  sku: string
  name: string
  qty: number
  unitPrice: number
  lineTotal: number
  notes?: string | null
  quoteOnRequest?: boolean
}

export type OrderNotifyInput = {
  requestNumber: string
  customerName: string
  submittedBy: string // link label, or order-user/portal name - never raw customer-typed text without escaping downstream
  lines: NotifyLine[]
  subtotal: number
  taxRate: number
  tax: number
  total: number
  customerNotes: string | null
  detailUrl: string
}

function lineIsQuoted(line: NotifyLine): boolean {
  return !!line.quoteOnRequest || isQuoteOnRequestPrice(line.unitPrice)
}

// Every customer-supplied string (submittedBy, customerNotes, a line
// name) is escaped here, individually, right where it's interpolated -
// never trust that it was already safe. No markdown or rich rendering at
// all, just escaped plain text in a plain table, per spec 7.1's "render
// customer text as escaped plain text everywhere" rule.
export function buildOrderNotifyEmail(input: OrderNotifyInput): { subject: string; html: string } {
  const pricedLines = input.lines.map((l) => ({ price: lineIsQuoted(l) ? 0 : l.unitPrice, qty: l.qty }))
  const subtotalLabel = formatOrderSubtotal(pricedLines)
  const quoteOnly = input.lines.length > 0 && input.lines.every((l) => lineIsQuoted(l))
  const mixedQuote = input.lines.some((l) => lineIsQuoted(l)) && !quoteOnly
  const totalLabel = quoteOnly
    ? formatOrderSubtotal(pricedLines)
    : mixedQuote
      ? `$${input.total.toFixed(2)} (+ quoted items)`
      : `$${input.total.toFixed(2)}`
  const subject = `New order request ${input.requestNumber} from ${input.customerName} (${quoteOnly ? totalLabel : `$${input.total.toFixed(2)} est.`}${mixedQuote ? ' + quoted items' : ''})`
  const html = `
    <h2>${quoteOnly ? 'New quote request' : 'New order request'} ${escapeHtml(input.requestNumber)}</h2>
    <p><strong>Customer:</strong> ${escapeHtml(input.customerName)}</p>
    <p><strong>Submitted by:</strong> ${escapeHtml(input.submittedBy)}</p>
    ${renderLineItemsTable(input.lines)}
    <p>
      Estimated subtotal: ${escapeHtml(subtotalLabel)}<br/>
      Estimated tax (${input.taxRate}%): ${quoteOnly ? 'Quoted on request' : `$${input.tax.toFixed(2)}`}<br/>
      <strong>Estimated total: ${escapeHtml(totalLabel)}</strong>
    </p>
    ${input.customerNotes ? `<p><strong>Customer notes:</strong> ${escapeHtml(input.customerNotes)}</p>` : ''}
    <p><a href="${escapeHtml(input.detailUrl)}">View this order request</a></p>
  `
  return { subject, html }
}

export type FlaggedOrderNotifyInput = OrderNotifyInput & {
  lineFlagMessages: string[] // already-rendered, admin-only text (may include SKU - fine, this is internal)
  orderFlagReasons: string[]
}

export function buildFlaggedOrderNotifyEmail(input: FlaggedOrderNotifyInput): { subject: string; html: string } {
  const base = buildOrderNotifyEmail(input)
  const reasons = [...input.lineFlagMessages, ...input.orderFlagReasons]
  const html = `
    <h2 style="color:#b45309">Double-check: order request ${escapeHtml(input.requestNumber)}</h2>
    <ul>${reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
    ${base.html}
  `
  return { subject: `Double-check: ${base.subject}`, html }
}

function renderLineItemsTable(lines: NotifyLine[]): string {
  const rows = lines
    .map((l) => {
      const unit = lineIsQuoted(l) ? formatCatalogItemPrice(0, l.notes) : formatCatalogItemPrice(l.unitPrice, l.notes)
      const total = lineIsQuoted(l) ? formatOrderLineTotal(0, l.qty) : formatOrderLineTotal(l.unitPrice, l.qty)
      return `<tr><td>${escapeHtml(l.sku)}</td><td>${escapeHtml(l.name)}</td><td>${l.qty}</td><td>${escapeHtml(unit)}</td><td>${escapeHtml(total)}</td></tr>`
    })
    .join('')
  return `<table border="1" cellpadding="6" cellspacing="0"><thead><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>${rows}</tbody></table>`
}

// Line-flag messages for the admin-only "Double-check" email/push - these
// may include the internal SKU (per spec 7.2, admin-only notices are
// allowed to), never shown anywhere on the customer path.
export function renderLineFlagMessages(lineFlags: Map<string, LineFlag[]>): string[] {
  const messages: string[] = []
  for (const [sku, flags] of lineFlags) {
    for (const flag of flags) messages.push(`${flag.message} (SKU ${sku})`)
  }
  return messages
}

export function buildOrderPushPayload(requestNumber: string, customerName: string): { title: string; body: string } {
  return { title: 'New order request', body: `${requestNumber} (${customerName})` }
}

export function buildFlaggedOrderPushPayload(requestNumber: string, customerName: string): { title: string; body: string } {
  return { title: 'Double-check: order request', body: `${requestNumber} (${customerName})` }
}
