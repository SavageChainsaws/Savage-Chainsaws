-- Hardening pass on the bot invoice-management API (PR review feedback,
-- see docs/bot-api.md and CHANGELOG.md). NOT YET APPLIED TO PRODUCTION -
-- needs Jesse's go-ahead first, same discipline as every other schema
-- change in this app (see docs/HANDOFF.md §7). The payments/mark-paid
-- endpoints in this PR will not actually work against a database that
-- hasn't run this migration (the new RPC below doesn't exist yet) - that's
-- intentional, not an oversight: nothing here should run against prod
-- without a human saying so first.

-- Lets a caller replay a retried POST .../payments request instead of
-- double-recording it - same purpose as bot_idempotency_keys for the older
-- bot_tokens routes, but scoped to this one table rather than a shared
-- claim table, since a payment row IS the durable record to replay (there's
-- no separate "response body" to cache). Partial + unique (not a plain
-- column-level UNIQUE) so two different invoices can reuse the same
-- idempotency key without colliding, and so NULL (no key supplied) never
-- counts as a duplicate of another NULL.
alter table invoice_payments add column if not exists idempotency_key text;

create unique index if not exists invoice_payments_invoice_idempotency_key_idx
  on invoice_payments (invoice_id, idempotency_key)
  where idempotency_key is not null;

-- The one place a payment is actually recorded - SELECT ... FOR UPDATE
-- locks the invoice row for the duration of this transaction, so two
-- concurrent calls for the same invoice (e.g. a retried request racing its
-- own original) can never both read the same balance and both decide it's
-- safe to insert. Everything from "is this invoice still payable" through
-- "does this push the balance to zero" happens inside that lock.
--
-- Deliberately plain SECURITY INVOKER, not SECURITY DEFINER - this is only
-- ever called by the service-role admin client (which already has full
-- table access), never exposed to anon/authenticated via PostgREST. EXECUTE
-- is revoked from PUBLIC and granted only to service_role below, so this
-- doesn't become another entry in the "SECURITY DEFINER function anon/
-- authenticated can call" advisor finding category.
--
-- Raises a plain exception with a recognizable message for each business-
-- rule rejection (invoice_not_found / invoice_archived / invoice_already_paid
-- / duplicate_payment / amount_exceeds_balance:<balance>) - the calling
-- route maps each one to the right HTTP status (404/409/409/409/409) by
-- matching error.message, rather than needing a second round-trip to find
-- out why the insert didn't happen.
create or replace function record_invoice_payment(
  p_invoice_id uuid,
  p_amount numeric,
  p_method text,
  p_paid_on date,
  p_note text,
  p_created_by text,
  p_idempotency_key text default null,
  p_allow_overpayment boolean default false,
  p_force boolean default false
)
returns table (payment_id uuid, amount numeric, balance numeric, paid boolean, replayed boolean)
language plpgsql
as $$
declare
  v_invoice invoices;
  v_existing_id uuid;
  v_existing_amount numeric;
  v_duplicate_id uuid;
  v_paid_total numeric;
  v_balance numeric;
  v_new_balance numeric;
  v_payment_id uuid;
begin
  select * into v_invoice from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice_not_found';
  end if;
  if v_invoice.archived_at is not null then
    raise exception 'invoice_archived';
  end if;
  if v_invoice.paid_at is not null then
    raise exception 'invoice_already_paid';
  end if;

  -- Idempotency replay: the exact same (invoice, key) was already recorded
  -- - return that payment's own result again rather than inserting a
  -- second row or erroring. Checked before the duplicate guard below (a
  -- deliberate retry with the same key should never itself get flagged as
  -- a suspicious duplicate).
  if p_idempotency_key is not null then
    select id, amount into v_existing_id, v_existing_amount
    from invoice_payments
    where invoice_id = p_invoice_id and idempotency_key = p_idempotency_key;

    if v_existing_id is not null then
      select coalesce(sum(amount), 0) into v_paid_total from invoice_payments where invoice_id = p_invoice_id;
      v_new_balance := round(v_invoice.amount - v_paid_total, 2);
      return query select v_existing_id, v_existing_amount, v_new_balance, (v_new_balance <= 0), true;
      return;
    end if;
  end if;

  -- Duplicate guard: same invoice/amount/method/date within the last 10
  -- minutes with no idempotency key (or a different one) is almost always
  -- an accidental double-submit, not two genuinely separate payments -
  -- unless the caller explicitly confirms it really is with force:true.
  if not p_force then
    select id into v_duplicate_id
    from invoice_payments
    where invoice_id = p_invoice_id
      and amount = p_amount
      and method = p_method
      and paid_on = p_paid_on
      and created_at > now() - interval '10 minutes'
    limit 1;

    if v_duplicate_id is not null then
      raise exception 'duplicate_payment';
    end if;
  end if;

  select coalesce(sum(amount), 0) into v_paid_total from invoice_payments where invoice_id = p_invoice_id;
  v_balance := round(v_invoice.amount - v_paid_total, 2);

  if p_amount > v_balance and not p_allow_overpayment then
    raise exception 'amount_exceeds_balance:%', v_balance;
  end if;

  insert into invoice_payments (invoice_id, amount, method, paid_on, note, created_by, idempotency_key)
  values (p_invoice_id, p_amount, p_method, p_paid_on, p_note, p_created_by, p_idempotency_key)
  returning id into v_payment_id;

  v_new_balance := round(v_balance - p_amount, 2);

  -- Auto-mark-paid at a $0 (or negative, if overpayment was allowed)
  -- balance - same write toggleManualPaid does by hand. No email here
  -- (never - see hard rule #3) and no further action if the balance is
  -- still positive.
  if v_new_balance <= 0 then
    update invoices set paid_at = now(), paid_via = 'manual' where id = p_invoice_id;
  end if;

  return query select v_payment_id, p_amount, v_new_balance, (v_new_balance <= 0), false;
end;
$$;

revoke all on function record_invoice_payment(uuid, numeric, text, date, text, text, text, boolean, boolean) from public;
grant execute on function record_invoice_payment(uuid, numeric, text, date, text, text, text, boolean, boolean) to service_role;
