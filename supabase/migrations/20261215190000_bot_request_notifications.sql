-- Backstop notifier for the Bot Request Inbox (follow-up to PR #137).
-- NOT YET APPLIED TO PRODUCTION - needs Jesse's go-ahead first, same
-- discipline as every other schema change in this app. See the
-- "Backstop notifier" section of docs/bot-api.md for the full spec.
--
-- This table is the ONLY thing the backstop cron is ever allowed to
-- write - see app/api/cron/bot-requests-backstop/route.ts and its tests.
-- It never touches bot_requests/bot_request_comments/bot_request_events
-- and never calls any of the claude_* functions.
--
-- Only 'approved_waiting'/'pending_waiting' are supported right now -
-- the spec's third kind, 'flagged_order_waiting' (for the not-yet-built
-- customer order page's order_requests table), is deliberately left out:
-- request_id here references bot_requests specifically, and an order
-- isn't a bot_requests row, so that kind needs its own column (or its
-- own small table) once the order page actually exists - not invented
-- ahead of time against a table that doesn't exist yet.
create table public.bot_request_notifications (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.bot_requests(id) on delete cascade,
  kind text not null check (kind in ('approved_waiting', 'pending_waiting')),
  last_notified_at timestamptz not null default now(),
  notify_count int not null default 1,
  unique (request_id, kind)
);

alter table public.bot_request_notifications enable row level security;
create policy "admins full access to bot_request_notifications" on public.bot_request_notifications for all using (is_admin());
grant select on public.bot_request_notifications to authenticated;
grant insert, update, delete on public.bot_request_notifications to authenticated;
-- No policy/grant for anon or customer/referral-scoped authenticated rows
-- - the cron route is the only real writer, via the service-role client
-- after its own CRON_SECRET check (RLS here is defense in depth, same as
-- every other bot-adjacent table in this app).

-- Atomic claim: lets the cron notify for a (request, kind) pair at most
-- once per p_renotify_hours, and makes two overlapping cron runs safe -
-- the UPDATE's own WHERE clause is what makes this atomic: when the
-- conflicting row's last_notified_at is NOT yet past the renotify
-- window, the "DO UPDATE ... WHERE" guard fails for that row, nothing is
-- written, and RETURNING yields no row for it (ordinary, documented
-- Postgres ON CONFLICT behavior) - the caller gets back false (not
-- claimed) rather than a false "claimed" from two racing requests both
-- passing a separate check-then-write.
create or replace function public.claim_bot_request_notification(p_request_id uuid, p_kind text, p_renotify_hours numeric)
returns boolean
language plpgsql
security definer
set search_path = 'public'
as $$
declare
  v_claimed boolean := false;
begin
  insert into public.bot_request_notifications (request_id, kind, last_notified_at, notify_count)
  values (p_request_id, p_kind, now(), 1)
  on conflict (request_id, kind) do update
    set last_notified_at = now(), notify_count = bot_request_notifications.notify_count + 1
    where bot_request_notifications.last_notified_at < now() - (p_renotify_hours || ' hours')::interval
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$$;

revoke all on function public.claim_bot_request_notification(uuid, text, numeric) from public;
grant execute on function public.claim_bot_request_notification(uuid, text, numeric) to service_role;
