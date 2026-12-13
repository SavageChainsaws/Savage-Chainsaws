# Bot Invoice API

A server-side API for App Bot and Stem to create, edit, and record payments
on invoices without logging into the admin UI. This is a **separate**
system from the older `/api/bot/app|financial|unit/*` routes - those
authenticate with a per-bot token minted from `/bot-tokens`; this one
authenticates with a single shared secret both bots hold, because there's
no per-bot ownership split for invoice work the way there is between App
Bot and Unit Bot.

> **Deployment note**: the payments endpoint's atomicity (and `PATCH`'s
> auto-mark-paid on an edit) depend on a Postgres function
> (`record_invoice_payment`) added in
> `supabase/migrations/20261210000000_harden_bot_invoice_api.sql`, which has
> **not been applied to production** as of this PR - that needs Jesse's
> go-ahead first. Until it's applied, `POST .../payments` returns a `500`
> with a message saying so, rather than failing cryptically.

## Auth

Every request needs two headers:

```
Authorization: Bearer <BOT_API_KEY>
X-Bot-Caller: app_bot | stem
```

- `Authorization: Bearer <BOT_API_KEY>` - the shared secret (set as a
  Vercel env var, `BOT_API_KEY`, in both Production and Preview; trimmed
  before comparing, so a stray trailing newline from pasting it doesn't
  break everything). Compared with `crypto.timingSafeEqual` on a SHA-256
  digest of each side, so a wrong key gets a flat `401` with no timing
  signal. There is no per-bot key - App Bot and Stem use the exact same
  value.
- `X-Bot-Caller: app_bot` or `X-Bot-Caller: stem` - which bot is calling,
  used only to label `bot_audit_log` rows (as `invoice_api:app_bot` /
  `invoice_api:stem` - namespaced so this API's rate limit/audit trail
  never shares a bucket with App Bot's *other*, older `/api/bot/app/*`
  routes) and `invoice_payments.created_by` (plain `app_bot`/`stem` there).
  It is **not** a security boundary (either caller can claim to be either
  bot) - missing or invalid gets a `400`, not a `401`.

A bad/missing key: `401 {"error": "Not authorized"}`
A missing/invalid caller header: `400 {"error": "Missing or invalid X-Bot-Caller header..."}`
Too many requests from one caller (120/min): `429` with `Retry-After`.
Every denied request (400/404/409 included, not just 401/429) is logged to
`bot_audit_log` with a `reason`, same as a success.

## Hard rules (enforced by what these routes simply never call, not a flag)

- No endpoint here ever calls Resend, generates/refreshes a Stripe or
  Square payment link, archives, or deletes anything. Sending an invoice to
  a customer and taking an online card payment both stay a human click in
  the admin UI.
- Every write is logged to `bot_audit_log` (who, what, before/after) and
  rate-limited the same as every other bot in this app (120 req/min/caller).
  Reads (every `GET`) are logged too, under the same counter.
- A new invoice is **always** created with `status: 'draft'` - a human
  still reviews and sends it.
- Editing (`PATCH`) only works on a **draft that hasn't been sent yet**
  (`status = 'draft' AND sent_at IS NULL`) - the same gate the older
  `bot_tokens` system's `forbiddenInvoicePatchReason` enforces. Once Jesse
  has emailed it (even a still-unpaid one), it's his from that point on -
  `409`.
- A line item can never be named like one of the lines this app computes
  automatically (FL Sales Tax, Card Processing Fee, Referral Discount,
  Priority Fee) - rejected with `400` on both `POST` and `PATCH`.

## Endpoints

All under `/api/bot/`. Replace `$KEY` and pick `app_bot`/`stem` for
`X-Bot-Caller` in the examples below.

### `GET /api/bot/customers?search=<name>`

Find a customer by (partial, case-insensitive) name. **Read-only - there is
no `POST /api/bot/customers`.** Creating a customer is still only
`POST /api/bot/app/customers` (the older, per-bot-token App Bot system) -
see `docs/HANDOFF.md` §6/§7.

```bash
curl "https://app.savagechainsaws.com/api/bot/customers?search=Reliable" \
  -H "Authorization: Bearer $KEY" \
  -H "X-Bot-Caller: app_bot"
```

```json
{ "customers": [{ "id": "...", "name": "Reliable Lawn Services", "email": "...", "phone": "...", "business_name": null, "address": null }] }
```

### `GET /api/bot/invoices?customer_id=&status=`

List invoices (optionally filtered), each with its line items, total,
paid status, recorded payments, and running balance (`amount` minus every
`invoice_payments` row - never negative here; an overpaid invoice is
already `paid: true` by the time it could go negative).

```bash
curl "https://app.savagechainsaws.com/api/bot/invoices?customer_id=$CUSTOMER_ID" \
  -H "Authorization: Bearer $KEY" \
  -H "X-Bot-Caller: stem"
```

```json
{
  "invoices": [
    {
      "id": "...", "invoice_number": "SC-0061", "status": "sent",
      "amount": 320.00, "line_items": [...], "paid": false,
      "payments": [{ "amount": 100, "method": "Zelle", "paid_on": "2026-12-01", "note": null }],
      "balance": 220.00
    }
  ]
}
```

### `GET /api/bot/invoices/:number`

One invoice by its number (e.g. `SC-0061`), same shape as a list row.

```bash
curl https://app.savagechainsaws.com/api/bot/invoices/SC-0061 \
  -H "Authorization: Bearer $KEY" \
  -H "X-Bot-Caller: app_bot"
```

### `POST /api/bot/invoices`

Creates a **draft** invoice. Uses the same billing code path as the admin
Create flow: `next_invoice_number()`, the shop's FL sales-tax rate
(currently 6.5%), the 3% card-fee toggle, and a rendered + uploaded PDF.
There's no Parts/Labor split here (the bot API doesn't categorize line
items) - every item renders under one itemized table with its own
subtotal.

```bash
curl -X POST https://app.savagechainsaws.com/api/bot/invoices \
  -H "Authorization: Bearer $KEY" \
  -H "X-Bot-Caller: app_bot" \
  -H "Content-Type: application/json" \
  -d '{
    "customer_id": "11111111-1111-1111-1111-111111111111",
    "line_items": [
      { "description": "Oil filter (B&S)", "qty": 1, "unit_price": 12.50 },
      { "description": "Spark plug NGK BKR5E", "qty": 2, "unit_price": 5.79 },
      { "description": "Labor", "qty": 2.5, "unit_price": 100 }
    ],
    "apply_card_fee": true,
    "notes": "Customer requested a quote before approving labor."
  }'
```

Each `line_items[]` entry:
- `description` - required, non-empty, **at most 200 characters**, and
  must not match a reserved line (see Hard rules above) - `400` otherwise.
- `unit_price` - required, **must be a positive number with at most 2
  decimal places** (`10.999` is rejected, not silently rounded) - `400`
  otherwise.
- `qty` - optional (defaults to `1`), must be a positive number with at
  most 2 decimal places if given - **not floored**, so `2.5` (e.g. 2.5
  hours of labor) is a legitimate value, not rounded down to `2`.

At most **100 line items** per request - `400` past that.

Optional body fields: `apply_card_fee` (bool, default `true`), `taxable`
(bool, default `true` - set `false` for a labor-only job to get the FL
sales-tax exemption), `notes` (string).

Response (`201`):

```json
{ "id": "...", "invoice_number": "SC-0068", "status": "draft", "amount": 27.70, "line_items": [...], "pdf_url": "https://..." }
```

### `PATCH /api/bot/invoices/:number`

Edits a draft that hasn't been sent yet (`status = 'draft' AND sent_at IS
NULL` - see Hard rules). Takes the **same body shape and line-item
validation as `POST`** - this re-submits and recomputes the entire
line-item list, tax, and card fee, the same way the admin Edit form does;
it's not a partial field patch, except for `notes`: **omit `notes` entirely
to keep whatever's already on the invoice** (send `notes: null` or
`notes: ""` to actually clear it). Any existing (now-stale) Stripe/Square
payment link is cleared, never recreated. If the new total ends up at or
below whatever's already recorded in `invoice_payments`, the invoice is
marked paid the same way `POST .../payments` does.

```bash
curl -X PATCH https://app.savagechainsaws.com/api/bot/invoices/SC-0068 \
  -H "Authorization: Bearer $KEY" \
  -H "X-Bot-Caller: app_bot" \
  -H "Content-Type: application/json" \
  -d '{
    "line_items": [
      { "description": "Oil filter (B&S)", "qty": 1, "unit_price": 12.50 },
      { "description": "Spark plug NGK BKR5E", "qty": 2, "unit_price": 5.79 },
      { "description": "Fuel filter (B&S)", "qty": 1, "unit_price": 6.33 }
    ],
    "apply_card_fee": true
  }'
```

`409` if the invoice has already been sent, is paid, or is archived.

### `POST /api/bot/invoices/:number/payments`

Records a real payment against an invoice - stored in `invoice_payments`,
**never** as a negative line item (that was the old convention, and it's
exactly what made one real invoice's own `amount` field silently stop
meaning "the total" - see `CHANGELOG.md`). Line items, tax, and the card
fee are never recalculated because of a payment. Once the balance reaches
$0 (or below), the invoice is marked paid (`paid_at`/`paid_via: 'manual'`,
same as the admin UI's Mark Paid toggle) - no email is sent.

Everything below is enforced **atomically** in one Postgres function
(`record_invoice_payment`, row-locked with `SELECT ... FOR UPDATE` for the
whole decision) - see the deployment note at the top of this file.

```bash
curl -X POST https://app.savagechainsaws.com/api/bot/invoices/SC-0068/payments \
  -H "Authorization: Bearer $KEY" \
  -H "X-Bot-Caller: stem" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: a-key-you-generate-per-attempt" \
  -d '{ "amount": 27.70, "method": "Zelle", "date": "2026-12-09", "note": "Paid in full" }'
```

Body fields:
- `amount` - required, positive, **at most 2 decimal places** (`400`
  otherwise - not silently rounded).
- `method` - required, one of `Apple Cash`, `Zelle`, `Cash`, `Check`.
- `date` - required, `YYYY-MM-DD`.
- `note` - optional string.
- `allow_overpayment` - optional bool, default `false`. Without it, an
  `amount` greater than the current balance is rejected (`409`, with the
  actual balance in the error message) rather than silently accepted.
- `force` - optional bool, default `false`. Without it, a payment matching
  an existing one on the same invoice (same `amount`/`method`/`date`)
  recorded in the last 10 minutes is rejected as a likely accidental
  double-submit (`409`), not silently recorded twice.

`Idempotency-Key` header (optional) - send the same key on a retried
request and it replays the original result (`200` + `Idempotent-Replay:
true`) instead of recording a second payment; a first/only attempt gets
`201`.

`409` if the invoice is already marked paid or is archived. `404` if it
doesn't exist.

Response (`201`, or `200` on a replay):

```json
{ "invoice_number": "SC-0068", "payment": {...}, "balance": 0, "paid": true, "replayed": false, "pdf_url": "https://..." }
```

`balance` is the **true, signed** value - it can be negative if
`allow_overpayment` was used for a payment larger than the remaining
balance. The PDF itself never shows a negative Balance Due (it's clamped to
$0 there); only this JSON response carries the signed figure.

### `POST /api/bot/invoices/:number/mark-paid`

Same write as the admin UI's Mark Paid toggle (`paid_at`/`paid_via:
'manual'`) - for a payment taken some way this API doesn't itemize (e.g.
tap-to-pay in person), rather than a tracked `invoice_payments` row. No
body, no email.

```bash
curl -X POST https://app.savagechainsaws.com/api/bot/invoices/SC-0068/mark-paid \
  -H "Authorization: Bearer $KEY" \
  -H "X-Bot-Caller: app_bot"
```

`409` if already marked paid or archived.

## Notes on the existing bot tokens (App Bot's other endpoints)

`/api/bot/app/*`, `/api/bot/financial/*`, and `/api/bot/unit/*` are
unrelated to this API and keep using their own per-bot hashed tokens from
`/bot-tokens`. If App Bot's calls to those routes are getting `401`,
that's a different, separate credential - see `docs/HANDOFF.md`.
