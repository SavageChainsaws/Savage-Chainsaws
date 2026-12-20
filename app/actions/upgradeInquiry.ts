'use server'

import { headers } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendEmail } from '@/lib/email'
import { sendPushToAdmins } from '@/lib/push'
import { escapeHtml } from '@/lib/text'
import { resolveUpgradeRequestLine } from '@/lib/orderPage/chainsawUpgrades'
import { isPublicRateLimited, recordPublicRateLimitHit } from '@/lib/orderPage/publicRateLimit'

const MAX_LINES = 100
const MAX_QTY_PER_LINE = 999
const MAX_NOTES_LENGTH = 2000
const SUBMIT_BUCKET = 'upgrade_inquiry'
const SUBMIT_LIMIT = 10
const SUBMIT_WINDOW_MINUTES = 15
const DEFAULT_NOTIFY_EMAIL = 'jesse@savagechainsaws.com'

export type UpgradeInquiryInput = {
  submissionId: string
  name: string
  phone: string
  email: string
  notes: string
  honeypot: string
  upgradeLines: { id: string; make: string; model: string; qty: number }[]
}

export type UpgradeInquiryResult = { ok: true } | { ok: false; error: string }

// Public standalone quote request for /upgrades when the visitor did not
// arrive from a customer order link. Never stores prices. Lands in Jesse's
// inbox by email/push rather than order_requests, because that table
// requires a customer_id this public page does not have.
export async function submitUpgradeInquiryAction(input: UpgradeInquiryInput): Promise<UpgradeInquiryResult> {
  if (input.honeypot) return { ok: true }

  const admin = createAdminClient()
  if (!admin) return { ok: false, error: 'Quote requests are not available right now. Please try again shortly.' }

  const headersList = await headers()
  const ip = (headersList.get('x-forwarded-for') || 'unknown').split(',')[0]!.trim()
  if (await isPublicRateLimited(admin, SUBMIT_BUCKET, ip, SUBMIT_LIMIT, SUBMIT_WINDOW_MINUTES)) {
    return { ok: false, error: 'Too many submissions from this connection recently. Please try again shortly.' }
  }

  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 200) : ''
  const phone = typeof input.phone === 'string' ? input.phone.trim().slice(0, 40) : ''
  const email = typeof input.email === 'string' ? input.email.trim().slice(0, 320) : ''
  const notes = typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim().slice(0, MAX_NOTES_LENGTH) : ''
  if (!name) return { ok: false, error: 'Please enter your name.' }
  if (!phone && !email) return { ok: false, error: 'Please enter a phone number or email so we can send your quote.' }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Please enter a valid email address.' }
  if (!Array.isArray(input.upgradeLines) || input.upgradeLines.length === 0) {
    return { ok: false, error: 'Add at least one upgrade before requesting a quote.' }
  }
  if (input.upgradeLines.length > MAX_LINES) return { ok: false, error: `Quote requests are limited to ${MAX_LINES} items.` }

  await recordPublicRateLimitHit(admin, SUBMIT_BUCKET, ip)

  const merged = new Map<string, { id: string; make: string; model: string; qty: number; name: string; specs: string }>()
  for (const raw of input.upgradeLines) {
    const resolved = resolveUpgradeRequestLine(raw || {})
    if (!resolved.ok) return { ok: false, error: resolved.error }
    if (resolved.line.qty > MAX_QTY_PER_LINE) return { ok: false, error: `One item's quantity exceeds the maximum of ${MAX_QTY_PER_LINE}.` }
    const key = `${resolved.line.id}::${resolved.line.make}::${resolved.line.model}`
    const existing = merged.get(key)
    merged.set(key, {
      id: resolved.line.id,
      make: resolved.line.make,
      model: resolved.line.model,
      qty: (existing?.qty || 0) + resolved.line.qty,
      name: resolved.line.name,
      specs: resolved.line.specs,
    })
  }

  const { data: setting } = await admin.from('shop_settings').select('value').eq('key', 'order_notify_email').maybeSingle()
  const notifyEmail = setting?.value || DEFAULT_NOTIFY_EMAIL
  const rows = [...merged.values()]
    .map((line) => `<tr><td>${escapeHtml(line.name)}</td><td>${escapeHtml(line.specs)}</td><td>${line.qty}</td><td>Quote on request</td></tr>`)
    .join('')
  const html = `
    <h2>New chainsaw upgrade quote request</h2>
    <p><strong>Name:</strong> ${escapeHtml(name)}</p>
    ${phone ? `<p><strong>Phone:</strong> ${escapeHtml(phone)}</p>` : ''}
    ${email ? `<p><strong>Email:</strong> ${escapeHtml(email)}</p>` : ''}
    <table border="1" cellpadding="6" cellspacing="0">
      <thead><tr><th>Item</th><th>Fitment</th><th>Qty</th><th>Price</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p>Prices upon request for build. No estimated total is included.</p>
    ${notes ? `<p><strong>Customer notes:</strong> ${escapeHtml(notes)}</p>` : ''}
  `

  try {
    const emailResult = await sendEmail({ to: notifyEmail, subject: `New upgrade quote request from ${name}`, html, replyTo: email || undefined })
    if (!emailResult.ok) {
      console.error('upgrade inquiry email failed:', emailResult.error)
      return { ok: false, error: 'Could not send the quote request. Please try again shortly.' }
    }
    await sendPushToAdmins({ title: 'New upgrade quote request', body: name })
  } catch (err) {
    console.error('upgrade inquiry notify failed:', err)
    return { ok: false, error: 'Could not send the quote request. Please try again shortly.' }
  }

  return { ok: true }
}
