-- Hotfix, found live during post-merge smoke testing of
-- 20261210000000_harden_bot_invoice_api.sql (same day it merged, before any
-- real usage): record_invoice_payment's RETURNS TABLE output parameter
-- `amount` collided with invoice_payments.amount in every query that
-- referenced that column bare (no table qualifier) - Postgres can't tell
-- whether a bare `amount` means the OUT parameter or the table column, so
-- EVERY call to this function failed with "column reference amount is
-- ambiguous" before ever reaching the duplicate check or the insert. This
-- meant POST /api/bot/invoices/:number/payments was completely non-
-- functional - a 100% failure rate, not an edge case.
--
-- Fixed by aliasing invoice_payments as `ip` throughout and qualifying
-- every column reference. Re-verified directly against two throwaway
-- invoices (created and deleted in the same session, never touching a real
-- customer record): a full payment auto-marks paid at $0 and a second
-- payment attempt correctly rejects as invoice_already_paid; an over-
-- balance amount rejects with the real balance in the message; the same
-- Idempotency-Key replays the original result without a second insert; a
-- same amount/method/date payment without that key correctly rejects as a
-- likely duplicate.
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

  if p_idempotency_key is not null then
    select ip.id, ip.amount into v_existing_id, v_existing_amount
    from invoice_payments ip
    where ip.invoice_id = p_invoice_id and ip.idempotency_key = p_idempotency_key;

    if v_existing_id is not null then
      select coalesce(sum(ip.amount), 0) into v_paid_total from invoice_payments ip where ip.invoice_id = p_invoice_id;
      v_new_balance := round(v_invoice.amount - v_paid_total, 2);
      return query select v_existing_id, v_existing_amount, v_new_balance, (v_new_balance <= 0), true;
      return;
    end if;
  end if;

  if not p_force then
    select ip.id into v_duplicate_id
    from invoice_payments ip
    where ip.invoice_id = p_invoice_id
      and ip.amount = p_amount
      and ip.method = p_method
      and ip.paid_on = p_paid_on
      and ip.created_at > now() - interval '10 minutes'
    limit 1;

    if v_duplicate_id is not null then
      raise exception 'duplicate_payment';
    end if;
  end if;

  select coalesce(sum(ip.amount), 0) into v_paid_total from invoice_payments ip where ip.invoice_id = p_invoice_id;
  v_balance := round(v_invoice.amount - v_paid_total, 2);

  if p_amount > v_balance and not p_allow_overpayment then
    raise exception 'amount_exceeds_balance:%', v_balance;
  end if;

  insert into invoice_payments (invoice_id, amount, method, paid_on, note, created_by, idempotency_key)
  values (p_invoice_id, p_amount, p_method, p_paid_on, p_note, p_created_by, p_idempotency_key)
  returning id into v_payment_id;

  v_new_balance := round(v_balance - p_amount, 2);

  if v_new_balance <= 0 then
    update invoices set paid_at = now(), paid_via = 'manual' where id = p_invoice_id;
  end if;

  return query select v_payment_id, p_amount, v_new_balance, (v_new_balance <= 0), false;
end;
$$;

revoke all on function record_invoice_payment(uuid, numeric, text, date, text, text, text, boolean, boolean) from public;
grant execute on function record_invoice_payment(uuid, numeric, text, date, text, text, text, boolean, boolean) to service_role;
