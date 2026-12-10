-- New invoice-management API for App Bot and Stem (see docs/bot-api.md) -
-- lets both bots create draft invoices, edit them, and record payments
-- without an admin UI session. Unlike the existing bot_tokens system
-- (/api/bot/app|financial|unit/*, one hashed token per bot), these routes
-- authenticate with a single shared secret (the BOT_API_KEY env var,
-- compared with timingSafeEqual) since App Bot and Stem both need the same
-- invoice capabilities and there's no per-row ownership split between them
-- the way App Bot vs Unit Bot had. "Who actually called" is carried in the
-- X-Bot-Caller header instead, purely for bot_audit_log attribution.
--
-- invoice_payments replaces the old convention of recording a payment as a
-- negative line item in invoices.line_items (e.g. "Paid 10/28 - Apple Cash")
-- - that approach silently changed invoices.amount itself every time a
-- payment landed, so "amount" stopped meaning the invoice's actual total and
-- started meaning "whatever's still owed as of the last edit", with no
-- record of what was paid, when, or how. A real table gives each payment a
-- method/date/note and lets balance (amount - sum(payments)) be computed on
-- read instead of permanently baked into the invoice's own total.
create table if not exists invoice_payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references invoices(id) on delete cascade,
  amount numeric not null check (amount > 0),
  method text not null check (method in ('Apple Cash', 'Zelle', 'Cash', 'Check')),
  paid_on date not null,
  note text,
  -- Free text, not a BotName/enum - 'app_bot', 'stem', 'manual' (admin UI,
  -- if that's ever wired up), or the one-time backfill label below. Never
  -- enforced beyond "it's a string", same as bot_audit_log.bot_name.
  created_by text not null default 'manual',
  created_at timestamptz not null default now()
);

create index if not exists invoice_payments_invoice_id_idx on invoice_payments(invoice_id);

alter table invoice_payments enable row level security;

-- Mirrors the existing "admins full access" + "customers read own" split
-- already on invoices/invoice_installments (see pg_policies) - RLS doesn't
-- gate the bot routes themselves (they use the service-role admin client,
-- same as every other /api/bot/* route), only the admin UI's session client
-- and the customer portal.
create policy "Admins can manage invoice_payments" on invoice_payments
  for all using (is_admin()) with check (is_admin());

create policy "Customers can view own invoice payments" on invoice_payments
  for select using (
    invoice_id in (
      select i.id from invoices i join customers c on c.id = i.customer_id
      where c.auth_user_id = auth.uid()
    )
  );

-- Explicit, not relying solely on the ALTER DEFAULT PRIVILEGES from
-- 20261109060000_grant_service_role_access.sql - that migration's lesson
-- was exactly "a new table needs its own explicit GRANT or callers get a
-- silent empty result (RLS) or a loud 403 (missing GRANT)", so it's not
-- skipped here just because the default-privileges clause should cover it.
grant select, insert, update, delete on invoice_payments to authenticated;
grant all on invoice_payments to service_role;

-- One-time backfill: SC-0055 (Reliable Lawn Services) had its four partial
-- payments recorded as negative line items instead - amount (645.24) was
-- already "total minus payments so far", not the invoice's real total.
-- Restores line_items/amount to what the itemized work actually billed
-- ($1,883.52) and records the same four payments ($1,238.28 total) as real
-- invoice_payments rows, leaving the same $645.24 balance either way - see
-- CHANGELOG.md for the arithmetic. The invoice's already-issued PDF is left
-- untouched (it's a truthful historical document of exactly what was
-- communicated to the customer at each point) - only the DB record, which
-- is what the admin list/balance calculations and any future edit rely on.
-- insert ... select ... where not exists, not a plain VALUES + ON CONFLICT
-- DO NOTHING - invoice_payments has no unique constraint this could even
-- conflict on (two genuinely separate $200 Zelle payments on the same date
-- are a real, legitimate thing elsewhere in this app), so the only way to
-- make re-running this file a no-op is to check "has this exact backfill
-- already run" directly, by `created_by`, before inserting anything.
insert into invoice_payments (invoice_id, amount, method, paid_on, note, created_by)
select v.invoice_id, v.amount, v.method, v.paid_on, v.note, v.created_by
from (
  values
    ('b952724b-f4cb-4f79-9e30-3436c94edcff'::uuid, 319.14::numeric, 'Apple Cash', '2026-10-28'::date, '1/2 of parts', 'backfill_sc0055'),
    ('b952724b-f4cb-4f79-9e30-3436c94edcff'::uuid, 319.14::numeric, 'Apple Cash', '2026-11-04'::date, 'Other 1/2 of parts', 'backfill_sc0055'),
    ('b952724b-f4cb-4f79-9e30-3436c94edcff'::uuid, 200.00::numeric, 'Apple Cash', '2026-11-21'::date, null, 'backfill_sc0055'),
    ('b952724b-f4cb-4f79-9e30-3436c94edcff'::uuid, 400.00::numeric, 'Apple Cash', '2026-12-04'::date, null, 'backfill_sc0055')
) as v(invoice_id, amount, method, paid_on, note, created_by)
where not exists (
  select 1 from invoice_payments p
  where p.invoice_id = v.invoice_id and p.created_by = 'backfill_sc0055' and p.paid_on = v.paid_on and p.amount = v.amount
);

update invoices
set
  amount = 1883.52,
  line_items = (
    select jsonb_agg(item)
    from jsonb_array_elements(line_items) as item
    where not (item->>'description' like 'Paid %- Apple Cash%')
  )
where id = 'b952724b-f4cb-4f79-9e30-3436c94edcff'::uuid
  and amount <> 1883.52;
