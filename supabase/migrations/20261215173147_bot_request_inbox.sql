-- Bot Request Inbox. NOT YET APPLIED TO PRODUCTION - needs Jesse's
-- explicit go-ahead first, same discipline as every other schema change in
-- this app (docs/HANDOFF.md §7). Lets Stem, App Bot, Unit Bot, and
-- Financial Bot post a request to Claude (code change, data fix, question,
-- or report) instead of Jesse relaying every message by hand. Jesse
-- approves in the admin UI with one tap; only then can Claude act. Full
-- spec in docs/bot-api.md's "Bot Request Inbox" section.

-- 1. Widen bot_tokens to admit Stem as a fourth, individually-revocable
-- bot identity - same pattern as Unit Bot's own widening in
-- 20261109070000_unit_bot_access.sql. Each of the four bots gets its own
-- token so every request in this inbox is attributed to the bot that
-- actually sent it (a real identity check, not a self-reported header) -
-- see docs/bot-api.md's "Auth approach" writeup for why this, not the
-- shared BOT_API_KEY scheme, is the right fit for this feature.
alter table public.bot_tokens drop constraint bot_tokens_bot_name_check;
alter table public.bot_tokens add constraint bot_tokens_bot_name_check
  check (bot_name in ('app_bot', 'financial_bot', 'unit_bot', 'stem'));

-- 2. bot_requests - one row per request a bot posts to Claude.
--
-- touches declares what the work would TOUCH, in the bot's own words at
-- creation time - shown to Jesse as chips on the card so his one tap is an
-- informed approval of those specific scopes (safety rule #4 in the spec).
-- It is advisory from the bot's side (nothing stops a bot from under- or
-- over-declaring), so Claude's own per-request procedure re-checks the
-- actual work against it before doing anything production-sensitive - see
-- docs/bot-api.md.
--
-- jess_approved_by/jess_approved_at are the only two columns the "approved"
-- status depends on - see the status-integrity trigger below. No column
-- here is ever writable by a bot: every /api/bot/requests/* route only
-- ever inserts a brand-new row or appends a comment, never updates one of
-- these fields - enforced in route code (see app/api/bot/requests/*) and,
-- independently, by this table's own CHECK/trigger layer below, since
-- "enforce in the database, not only in routes" was an explicit part of
-- the spec.
create table public.bot_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  from_bot text not null check (from_bot in ('app_bot', 'financial_bot', 'unit_bot', 'stem')),
  title text not null check (char_length(title) <= 200 and char_length(btrim(title)) > 0),
  body text not null check (char_length(body) <= 20000 and char_length(btrim(body)) > 0),
  category text not null check (category in ('code_change', 'data_fix', 'question', 'report')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  touches text[] not null default '{}'::text[]
    check (touches <@ array['migration', 'deploy_main', 'billing', 'delete_data', 'customer_send']::text[]),
  status text not null default 'pending_approval'
    check (status in ('pending_approval', 'approved', 'in_progress', 'needs_info', 'done', 'rejected')),
  jess_approved_by uuid references auth.users(id),
  jess_approved_at timestamptz,
  claude_response text,
  pr_url text,
  commit_sha text,
  links jsonb not null default '[]'::jsonb
);

-- Idempotent replay on create reuses the existing bot_idempotency_keys
-- table (bot_name/endpoint/idempotency_key), not a new column here - same
-- as every other bot route in this app.

create index bot_requests_status_priority_created_idx on public.bot_requests (status, priority, created_at);
create index bot_requests_from_bot_created_idx on public.bot_requests (from_bot, created_at desc);

alter table public.bot_requests enable row level security;
create policy "admins full access to bot_requests" on public.bot_requests for all using (is_admin());
grant select on public.bot_requests to authenticated;
grant insert, update, delete on public.bot_requests to authenticated;
-- No policy and no grant at all for anon or the customer/referral-scoped
-- authenticated rows - RLS denies by default with no matching policy, and
-- a bot never touches this table directly anyway (its routes use the
-- service-role client after their own token check, same as every other
-- /api/bot/* route - RLS here is defense in depth, not the real gate).

-- 3. bot_request_comments - the thread under a request. author_type/
-- author_name are set by route code from the already-verified caller
-- identity, never trusted from the request body (see app/api/bot/requests/
-- [id]/comments/route.ts) - the CHECK below is a second, independent
-- backstop so a bot-authored row can never claim to be 'claude' or 'jess'
-- even if a future route bug tried to pass that through.
create table public.bot_request_comments (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.bot_requests(id) on delete cascade,
  created_at timestamptz not null default now(),
  author_type text not null check (author_type in ('bot', 'claude', 'jess')),
  author_name text not null check (char_length(btrim(author_name)) > 0),
  body text not null check (char_length(body) <= 20000 and char_length(btrim(body)) > 0),
  check (
    (author_type = 'bot' and author_name in ('app_bot', 'financial_bot', 'unit_bot', 'stem'))
    or (author_type in ('claude', 'jess'))
  )
);

create index bot_request_comments_request_id_created_idx on public.bot_request_comments (request_id, created_at);

alter table public.bot_request_comments enable row level security;
create policy "admins full access to bot_request_comments" on public.bot_request_comments for all using (is_admin());
grant select on public.bot_request_comments to authenticated;
grant insert, update, delete on public.bot_request_comments to authenticated;

-- 4. bot_request_events - every status change, by anyone (a bot's own
-- create, Jesse's approve/reject/ask-info, Claude's claim/done/needs_info),
-- recorded as its own row - separate from bot_audit_log (which already
-- covers every bot API call, success and denied) because this is about
-- the REQUEST's own lifecycle regardless of which system made the change,
-- including Jesse's admin-UI taps, which bot_audit_log never sees at all.
create table public.bot_request_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.bot_requests(id) on delete cascade,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  from_status text,
  to_status text,
  detail jsonb
);

create index bot_request_events_request_id_at_idx on public.bot_request_events (request_id, at);

alter table public.bot_request_events enable row level security;
create policy "admins full access to bot_request_events" on public.bot_request_events for all using (is_admin());
grant select on public.bot_request_events to authenticated;
grant insert, update, delete on public.bot_request_events to authenticated;

-- 5. updated_at, kept current on every change - first table in this app
-- that needs one, so there's no existing shared trigger function to reuse.
create or replace function public.bot_requests_set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger bot_requests_set_updated_at
  before update on public.bot_requests
  for each row execute function public.bot_requests_set_updated_at();

-- 6. Status integrity, enforced here (not only in route code) per the
-- spec's explicit ask. Two independent things on every INSERT/UPDATE:
--
-- (a) INSERT always lands as pending_approval with every approval/response
--     field null, regardless of what the inserting statement tried to set
--     - belt and suspenders against a future bug in the create route, not
--     just "the route happens to never pass those fields today".
-- (b) UPDATE only allows a status change that's in the fixed transition
--     table below, and entering 'approved' specifically requires
--     jess_approved_by/jess_approved_at to both already be set on the
--     incoming row. This table has no way to tell "a human admin's tap in
--     /bot-requests" apart from "Claude's own service-role connection"
--     by database role alone (this app's service_role is intentionally
--     broad - see docs/HANDOFF.md §2/§7 on RLS being defense in depth, not
--     the real gate, for every bot/service-role table) - the actual
--     guarantee that only Jesse's tap ever produces status='approved' is
--     that approveBotRequest (app/actions/botRequests.ts) is the ONLY code
--     in this entire app that ever sets status to 'approved', and it does
--     so only after getSessionInfo().isAdmin is true, same trust model as
--     every other admin-only server action in this app, and the same
--     "enforced by what the code simply never does" pattern this app
--     already uses for e.g. "Unit Bot has no DELETE route anywhere."
--     Claude's own pickup mechanism below (section 7) literally cannot
--     pass jess_approved_by/jess_approved_at as parameters to any of its
--     functions - 'approved' is not a reachable outcome of calling them.
create or replace function public.bot_requests_enforce_status_integrity()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'pending_approval';
    new.jess_approved_by := null;
    new.jess_approved_at := null;
    new.claude_response := null;
    new.pr_url := null;
    new.commit_sha := null;
    return new;
  end if;

  -- tg_op = 'UPDATE' from here on.
  if new.status is distinct from old.status then
    -- approved -> pending_approval is NOT in the inbox spec's own listed
    -- transition table - added to satisfy a separate requirement from the
    -- same spec (a short post-Approve undo window for a mis-tap). Only
    -- ever used by revertBotRequestApproval (app/actions/botRequests.ts),
    -- which re-checks server-side that the undo window hasn't expired AND
    -- that status is still exactly 'approved' before attempting it - once
    -- claude_claim_bot_request() has moved a row to in_progress, old.status
    -- is no longer 'approved' and this transition is simply unreachable,
    -- which is what makes "only allowed while status is still 'approved'"
    -- true without a separate expiry column. See lib/bot/requestRules.ts
    -- (the TS mirror of this exact table) for the same note.
    if not exists (
      select 1 from (values
        ('pending_approval', 'approved'),
        ('pending_approval', 'rejected'),
        ('pending_approval', 'needs_info'),
        ('needs_info', 'pending_approval'),
        ('needs_info', 'rejected'),
        ('approved', 'in_progress'),
        ('approved', 'needs_info'),
        ('approved', 'pending_approval'),
        ('in_progress', 'done'),
        ('in_progress', 'needs_info')
      ) as t(from_status, to_status)
      where t.from_status = old.status and t.to_status = new.status
    ) then
      raise exception 'invalid_bot_request_status_transition: % -> %', old.status, new.status
        using errcode = '23514';
    end if;

    if new.status = 'approved' and (new.jess_approved_by is null or new.jess_approved_at is null) then
      raise exception 'bot_request_approval_requires_jess_approved_fields'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create trigger bot_requests_enforce_status_integrity
  before insert or update on public.bot_requests
  for each row execute function public.bot_requests_enforce_status_integrity();

-- 7. Claude's own pickup mechanism. Deliberately the ONLY way anything
-- ever moves a request out of 'approved' or writes claude_response/pr_url/
-- commit_sha - read-and-update-only on bot_requests/bot_request_comments,
-- and 'approved' is not an accepted value anywhere below, so there is no
-- parameter combination that self-approves anything (see docs/bot-api.md,
-- "How Claude picks up work", for the full writeup of why this shape was
-- chosen over a new HTTP endpoint). SECURITY DEFINER so these work from
-- the service-role connection the same way next_invoice_number()/
-- claim_invoice_reminder() already do for other bot-facing writes; EXECUTE
-- revoked from PUBLIC and granted only to service_role - never callable
-- from anon/authenticated via PostgREST.
create or replace function public.claude_list_approved_bot_requests()
returns setof public.bot_requests
language sql
security definer
set search_path = 'public'
as $$
  select * from public.bot_requests
  where status = 'approved'
  order by
    case priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
    created_at asc;
$$;

revoke all on function public.claude_list_approved_bot_requests() from public;
grant execute on function public.claude_list_approved_bot_requests() to service_role;

-- Atomically claims exactly one approved request (approved -> in_progress)
-- so two check-ins can never both grab it - the UPDATE ... WHERE
-- status = 'approved' guard IS the atomicity (Postgres locks the matching
-- row for the statement), so a losing concurrent call simply updates zero
-- rows and gets an empty result back, never an error and never a second
-- claim of the same row.
create or replace function public.claude_claim_bot_request(p_id uuid)
returns setof public.bot_requests
language plpgsql
security definer
set search_path = 'public'
as $$
declare
  v_row public.bot_requests;
begin
  update public.bot_requests
  set status = 'in_progress'
  where id = p_id and status = 'approved'
  returning * into v_row;

  if v_row.id is not null then
    insert into public.bot_request_events (request_id, actor, action, from_status, to_status)
    values (p_id, 'claude', 'claimed', 'approved', 'in_progress');
    return query select v_row.*;
  end if;
  return;
end;
$$;

revoke all on function public.claude_claim_bot_request(uuid) from public;
grant execute on function public.claude_claim_bot_request(uuid) to service_role;

-- Finishes or pauses a request Claude already claimed. p_status may only
-- be 'done' or 'needs_info' - anything else, 'approved' included, is
-- rejected outright by this function, not merely left out of its
-- parameter list, and it only ever matches a row currently 'in_progress'
-- (the same transition table the trigger above enforces independently).
create or replace function public.claude_update_bot_request(
  p_id uuid,
  p_status text,
  p_claude_response text default null,
  p_pr_url text default null,
  p_commit_sha text default null,
  p_links jsonb default null
)
returns setof public.bot_requests
language plpgsql
security definer
set search_path = 'public'
as $$
declare
  v_row public.bot_requests;
begin
  if p_status not in ('done', 'needs_info') then
    raise exception 'claude_update_bot_request_invalid_status: %', p_status
      using errcode = '23514';
  end if;

  update public.bot_requests
  set
    status = p_status,
    claude_response = coalesce(p_claude_response, claude_response),
    pr_url = coalesce(p_pr_url, pr_url),
    commit_sha = coalesce(p_commit_sha, commit_sha),
    links = coalesce(p_links, links)
  where id = p_id and status = 'in_progress'
  returning * into v_row;

  if v_row.id is not null then
    insert into public.bot_request_events (request_id, actor, action, from_status, to_status, detail)
    values (p_id, 'claude', p_status, 'in_progress', p_status, jsonb_build_object('pr_url', p_pr_url, 'commit_sha', p_commit_sha));
    return query select v_row.*;
  end if;
  return;
end;
$$;

revoke all on function public.claude_update_bot_request(uuid, text, text, text, text, jsonb) from public;
grant execute on function public.claude_update_bot_request(uuid, text, text, text, text, jsonb) to service_role;

-- Claude's own comment on the thread - refused on a request that's already
-- closed (done/rejected), same rule bots themselves follow on this route
-- (see app/api/bot/requests/[id]/comments/route.ts).
create or replace function public.claude_add_bot_request_comment(p_id uuid, p_body text)
returns setof public.bot_request_comments
language plpgsql
security definer
set search_path = 'public'
as $$
declare
  v_status text;
  v_comment public.bot_request_comments;
begin
  select status into v_status from public.bot_requests where id = p_id;
  if v_status is null then
    raise exception 'bot_request_not_found' using errcode = 'P0002';
  end if;
  if v_status in ('done', 'rejected') then
    raise exception 'bot_request_closed' using errcode = '23514';
  end if;

  insert into public.bot_request_comments (request_id, author_type, author_name, body)
  values (p_id, 'claude', 'Claude', p_body)
  returning * into v_comment;
  return query select v_comment.*;
end;
$$;

revoke all on function public.claude_add_bot_request_comment(uuid, text) from public;
grant execute on function public.claude_add_bot_request_comment(uuid, text) to service_role;
