import { escapeHtml } from '@/lib/text'
import type { LineFlag } from './anomaly'

export type NotifyLine = { sku: string; name: string; qty: number; unitPrice: number; lineTotal: number; quoteOnRequest?: boolean }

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

// Every customer-supplied string (submittedBy, customerNotes, a line
// name) is escaped here, individually, right where it's interpolated -
// never trust that it was already safe. No markdown or rich rendering at
// all, just escaped plain text in a plain table, per spec 7.1's "render
// customer text as escaped plain text everywhere" rule.
export function buildOrderNotifyEmail(input: OrderNotifyInput): { subject: string; html: string } {
  const hasQuoteItems = input.lines.some((l) => l.quoteOnRequest)
  const quoteOnly = hasQuoteItems && input.lines.every((l) => l.quoteOnRequest)
  const subject = quoteOnly
    ? `New quote request ${input.requestNumber} from ${input.customerName}`
    : `New order request ${input.requestNumber} from ${input.customerName} ($${input.total.toFixed(2)} est.)`
  const html = `
    <h2>${quoteOnly ? 'New quote request' : 'New order request'} ${escapeHtml(input.requestNumber)}</h2>
    <p><strong>Customer:</strong> ${escapeHtml(input.customerName)}</p>
    <p><strong>Submitted by:</strong> ${escapeHtml(input.submittedBy)}</p>
    ${renderLineItemsTable(input.lines)}
    ${
      quoteOnly
        ? '<p>Upgrade items are quoted on request. No estimated total is included.</p>'
        : `<p>
      Estimated subtotal: $${input.subtotal.toFixed(2)}<br/>
      Estimated tax (${input.taxRate}%): $${input.tax.toFixed(2)}<br/>
      <strong>Estimated total: $${input.total.toFixed(2)}</strong>
      ${hasQuoteItems ? '<br/>Upgrade items are quoted on request and are not included in the estimated total.' : ''}
    </p>`
    }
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
    .map(
      (l) =>
        `<tr><td>${escapeHtml(l.sku)}</td><td>${escapeHtml(l.name)}</td><td>${l.qty}</td><td>${l.quoteOnRequest ? 'Quote on request' : `$${l.unitPrice.toFixed(2)}`}</td><td>${l.quoteOnRequest ? 'Quote on request' : `$${l.lineTotal.toFixed(2)}`}</td></tr>`
    )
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
