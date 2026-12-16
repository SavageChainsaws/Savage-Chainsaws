-- Customer order page (per-customer catalogs, shareable links, order-only
-- logins, Jesse's orders inbox, anomaly checks) + catalog bot API.
-- NOT YET APPLIED TO PRODUCTION - needs Jesse's go-ahead first, same
-- discipline as every other schema change in this app. Full spec in the
-- Bot Request Inbox (request "Customer order page (D'Angelo first)"),
-- summarized in docs/bot-api.md's "Customer order page" section and
-- docs/HANDOFF.md.
--
-- NOTHING here auto-orders from a supplier, auto-invoices, or charges a
-- customer. No Stripe/Square link is created by any route this migration
-- supports. No Resend email goes to a customer unless Jesse explicitly
-- turns the (default-off) confirmation email on, or clicks send himself.

-- 1. Shareable order link's slug on customers - editable by an admin,
-- optional (null until an admin sets one or a link is first created for
-- that customer). Format-checked here (lowercase letters/digits/hyphens);
-- reserved-word rejection (login/admin/api/etc) is app-level, since that
-- list is easier to keep in one TS file than to keep in sync with a DB
-- constraint. A real serial-like uniqueness collision is still caught
-- here by the partial unique index - NULL never conflicts with anything.
alter table public.customers add column order_slug text;
alter table public.customers add constraint customers_order_slug_format_check
  check (order_slug is null or (order_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(order_slug) between 2 and 60));
create unique index customers_order_slug_key on public.customers (order_slug) where order_slug is not null;

-- 2. catalog_categories - DATA, not code, so Jesse can add a category with
-- no deploy (4.0 of the spec). Seeded with the 8-category default
-- template every customer starts from; a brand-new customer immediately
-- has all 8 available, with an empty catalog until items are assigned.
create table public.catalog_categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name text not null check (char_length(name) between 1 and 100),
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.catalog_categories enable row level security;
create policy "admins full access to catalog_categories" on public.catalog_categories for all using (is_admin());
grant select on public.catalog_categories to authenticated;
grant insert, update, delete on public.catalog_categories to authenticated;

insert into public.catalog_categories (slug, name, sort_order) values
  ('bars-chains', 'Bars & Chains', 1),
  ('oil', 'Bar & Chain Oil / 2-Cycle Oil', 2),
  ('mower-blades', 'Mower Blades', 3),
  ('rope-climbing', 'Rope & Climbing Equipment', 4),
  ('safety-gear', 'Safety Gear', 5),
  ('silky-saws', 'Silky Hand Saws', 6),
  ('hand-tools', 'Hand Tools', 7),
  ('maintenance', 'Maintenance Items', 8);

-- 3. catalog_items - MASTER items, no price, no cost. A master item can
-- be hidden for every customer at once (active:false); there is no
-- default price a customer could ever fall back to - price only ever
-- lives on that customer's own customer_catalog_items row (4).
create table public.catalog_items (
  id uuid primary key default gen_random_uuid(),
  sku text not null unique check (sku ~ '^[A-Za-z0-9-]{1,40}$'),
  name text not null check (char_length(name) between 1 and 200),
  category_id uuid not null references public.catalog_categories(id),
  subcategory text,
  specs text check (specs is null or char_length(specs) <= 300),
  notes text,
  active boolean not null default true,
  image_url text,
  sort_order int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index catalog_items_category_id_idx on public.catalog_items (category_id);

alter table public.catalog_items enable row level security;
create policy "admins full access to catalog_items" on public.catalog_items for all using (is_admin());
grant select on public.catalog_items to authenticated;
grant insert, update, delete on public.catalog_items to authenticated;
-- Deliberately NO anon/authenticated-customer policy at all (4.3) - the
-- customer/order-user/link path never reads this table directly; it only
-- ever goes through a server route's own narrow, customer-scoped query
-- using the service-role client.

create or replace function public.catalog_items_set_updated_at()
returns trigger
language plpgsql
set search_path = 'public'
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger catalog_items_set_updated_at
  before update on public.catalog_items
  for each row execute function public.catalog_items_set_updated_at();

-- 4. customer_catalog_items - the ONLY place a price lives. A customer
-- sees an item only if the master item is active AND they have an
-- active row here; the price they see and pay is this row's price.
create table public.customer_catalog_items (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  catalog_item_id uuid not null references public.catalog_items(id),
  price numeric(10,2) not null check (price >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (customer_id, catalog_item_id)
);

create index customer_catalog_items_customer_id_idx on public.customer_catalog_items (customer_id);

alter table public.customer_catalog_items enable row level security;
create policy "admins full access to customer_catalog_items" on public.customer_catalog_items for all using (is_admin());
grant select on public.customer_catalog_items to authenticated;
grant insert, update, delete on public.customer_catalog_items to authenticated;

create trigger customer_catalog_items_set_updated_at
  before update on public.customer_catalog_items
  for each row execute function public.catalog_items_set_updated_at();

-- 5. order_page_links - many per customer, each separately revocable. The
-- code (not the slug) grants access; stored in plain text behind
-- admin-only RLS, same trust level as shop_settings.instant_signup_token,
-- so Jesse can copy a link again later without regenerating it.
create table public.order_page_links (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  code text not null unique check (char_length(code) >= 8),
  label text not null check (char_length(label) between 1 and 200),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  revoked_at timestamptz,
  last_used_at timestamptz
);

create index order_page_links_customer_id_idx on public.order_page_links (customer_id);

alter table public.order_page_links enable row level security;
create policy "admins full access to order_page_links" on public.order_page_links for all using (is_admin());
grant select on public.order_page_links to authenticated;
grant insert, update, delete on public.order_page_links to authenticated;

-- 6. customer_order_users - order-only logins, NOT customer_users (0 rows,
-- unused, a different model - see docs/HANDOFF.md §3). Deliberately a
-- fully separate identity from a real customer login: no profiles row, no
-- customers.auth_user_id link, no referral_sources.auth_user_id link.
create table public.customer_order_users (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  email text not null check (char_length(email) <= 320),
  name text not null check (char_length(name) between 1 and 200),
  user_id uuid references auth.users(id),
  active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

-- A plain table-level `unique (...)` constraint can't take an expression
-- like lower(email) - only a unique INDEX can. This is what actually
-- enforces "unique per customer, case-insensitive" (3.5 of the spec).
create unique index customer_order_users_customer_id_lower_email_key
  on public.customer_order_users (customer_id, lower(email));

alter table public.customer_order_users enable row level security;
create policy "admins full access to customer_order_users" on public.customer_order_users for all using (is_admin());
grant select on public.customer_order_users to authenticated;
grant insert, update, delete on public.customer_order_users to authenticated;
-- One narrow, deliberate exception to "no anon/customer policy anywhere
-- in this feature" (4.3): an order-only user's OWN session needs to read
-- its OWN single row (id/customer_id/active) to resolve who it is at all
-- - the exact same shape as the existing "customers can read their own
-- row via auth_user_id = auth.uid()" pattern already used everywhere else
-- in this app. This can never return another row (user_id must equal
-- auth.uid()), so it leaks nothing beyond "you are an order user for
-- customer X", which the user already knows.
create policy "order users can read their own row" on public.customer_order_users
  for select using (user_id = auth.uid() and active = true);
grant select on public.customer_order_users to authenticated;

-- 7. order_requests / order_request_items - what gets submitted. Hard
-- separation from the Bot Request Inbox (7.1 of the spec): no FK, trigger,
-- view, or union between this and bot_requests/bot_request_comments/
-- bot_request_events; order_requests.status values never appear in
-- bot_requests.status's own CHECK (deliberately disjoint value sets);
-- none of the claude_* functions reference these tables; no bot API route
-- is ever added that writes here. The /bot-requests admin page merging
-- these into one inbox view (7.1) is a UI-level merge of two separate
-- queries, never a schema-level union.
create sequence public.order_request_number_seq;

create or replace function public.next_order_request_number()
returns text
language plpgsql
security definer
set search_path = 'public'
as $$
begin
  if not (public.is_admin() or auth.role() = 'service_role') then
    raise exception 'Only an admin can generate an order request number.' using errcode = '42501';
  end if;
  return 'OR-' || lpad(nextval('order_request_number_seq')::text, 4, '0');
end;
$$;

create table public.order_requests (
  id uuid primary key default gen_random_uuid(),
  request_number text not null unique,
  customer_id uuid not null references public.customers(id),
  submitted_via text not null check (submitted_via in ('link', 'order_user', 'portal')),
  link_id uuid references public.order_page_links(id),
  link_label text,
  order_user_id uuid references public.customer_order_users(id),
  submitter_name text,
  submitter_email text,
  submitted_by_phone text,
  submission_id uuid not null unique,
  status text not null default 'new' check (status in ('new', 'reviewed', 'approved', 'declined', 'converted')),
  priority text not null default 'normal' check (priority in ('normal', 'high')),
  flagged boolean not null default false,
  flag_reasons jsonb,
  anomaly_checked_at timestamptz,
  anomaly_check_error text,
  customer_notes text,
  tax_rate numeric,
  est_subtotal numeric,
  est_tax numeric,
  est_total numeric,
  admin_notes text,
  converted_invoice_id uuid references public.invoices(id),
  notify_error text,
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  decided_at timestamptz
);

create index order_requests_customer_id_idx on public.order_requests (customer_id);
create index order_requests_status_idx on public.order_requests (status, submitted_at);
create index order_requests_flagged_idx on public.order_requests (flagged, status) where flagged = true;

alter table public.order_requests enable row level security;
create policy "admins full access to order_requests" on public.order_requests for all using (is_admin());
grant select on public.order_requests to authenticated;
grant insert, update, delete on public.order_requests to authenticated;

create table public.order_request_items (
  id uuid primary key default gen_random_uuid(),
  order_request_id uuid not null references public.order_requests(id) on delete cascade,
  catalog_item_id uuid references public.catalog_items(id) on delete set null,
  sku text not null,
  name text not null,
  specs text,
  qty numeric not null check (qty > 0),
  unit_price numeric not null check (unit_price >= 0),
  line_total numeric not null,
  flagged boolean not null default false,
  flags jsonb,
  created_at timestamptz not null default now()
);

create index order_request_items_order_request_id_idx on public.order_request_items (order_request_id);

alter table public.order_request_items enable row level security;
create policy "admins full access to order_request_items" on public.order_request_items for all using (is_admin());
grant select on public.order_request_items to authenticated;
grant insert, update, delete on public.order_request_items to authenticated;

-- 8. public_rate_limits - generic IP-keyed counter for the two public,
-- unauthenticated surfaces this feature adds (failed order-link code
-- lookups, and /order/login's sign-in-link requests - both 3.1/3.5 of the
-- spec). No RLS policy is added at all (same as bot_audit_log/
-- bot_idempotency_keys) - only the service-role client this route already
-- uses ever touches it; anon has no GRANT on it either.
create table public.public_rate_limits (
  id uuid primary key default gen_random_uuid(),
  bucket text not null,
  key text not null,
  created_at timestamptz not null default now()
);

create index public_rate_limits_bucket_key_idx on public.public_rate_limits (bucket, key, created_at);
alter table public.public_rate_limits enable row level security;

-- 9. Storage bucket for catalog photos - public-read (object names are
-- random UUIDs, never derived from sku/supplier/source filename, so a
-- public-read policy doesn't make anything guessable), admin-only write.
-- Deliberately NOT the invoices/rentals buckets' pattern of a public
-- upload policy - there is no "customer uploads a photo" case here.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('catalog-images', 'catalog-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "Admins can upload catalog-images bucket objects" on storage.objects
  for insert with check (bucket_id = 'catalog-images' and is_admin());
create policy "Admins can update catalog-images bucket objects" on storage.objects
  for update using (bucket_id = 'catalog-images' and is_admin()) with check (bucket_id = 'catalog-images' and is_admin());
create policy "Admins can delete catalog-images bucket objects" on storage.objects
  for delete using (bucket_id = 'catalog-images' and is_admin());
create policy "Allow public reads on catalog-images bucket" on storage.objects
  for select using (bucket_id = 'catalog-images');
