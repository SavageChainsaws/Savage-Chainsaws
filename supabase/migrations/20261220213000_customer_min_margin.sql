-- Per-customer minimum margin for the order sheet, plus admin-only
-- dealer cost / list price lookup columns. NOT applied to production
-- until Jesse's explicit go-ahead, same discipline as every other
-- schema change in this app.
--
-- min_margin_pct lives on order_page_links (the table that governs each
-- /order/<slug>-<code> link) AND on customer_order_sheets (one row per
-- customer). The customer-level row is the dashboard source of truth so
-- portal / order-user catalogs stay in sync with the shareable links,
-- and so a margin can be saved before the first link exists.
--
-- Neither value is stored on customers: that table is readable (and
-- partly writable) by the customer themselves via "customers read own
-- row" / "customers update own row", which would leak the margin.
--
-- catalog_item_costs is created with IF NOT EXISTS so this file merges
-- cleanly with PR #141's 20261220040000_catalog_item_costs.sql. dealer_cost
-- and list_price are added with ADD COLUMN IF NOT EXISTS; PR #141's
-- existing `cost` column remains the dealer-cost fallback.

-- 1. Per-link minimum margin. Null = use the default catalog price.
alter table public.order_page_links
  add column if not exists min_margin_pct numeric(5,2);

alter table public.order_page_links
  drop constraint if exists order_page_links_min_margin_pct_check;

alter table public.order_page_links
  add constraint order_page_links_min_margin_pct_check
  check (min_margin_pct is null or (min_margin_pct >= 0 and min_margin_pct < 95));

-- 2. Per-customer order-sheet settings. Admin-only RLS, never granted
-- to anon, never readable by a customer or order-only user.
create table if not exists public.customer_order_sheets (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  min_margin_pct numeric(5,2),
  updated_at timestamptz not null default now(),
  constraint customer_order_sheets_min_margin_pct_check
    check (min_margin_pct is null or (min_margin_pct >= 0 and min_margin_pct < 95))
);

alter table public.customer_order_sheets enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'customer_order_sheets'
      and policyname = 'admins full access to customer_order_sheets'
  ) then
    create policy "admins full access to customer_order_sheets"
      on public.customer_order_sheets
      for all
      using (is_admin())
      with check (is_admin());
  end if;
end $$;

grant select, insert, update, delete on public.customer_order_sheets to authenticated;
grant select, insert, update, delete on public.customer_order_sheets to service_role;

drop trigger if exists customer_order_sheets_set_updated_at on public.customer_order_sheets;
create trigger customer_order_sheets_set_updated_at
  before update on public.customer_order_sheets
  for each row execute function public.catalog_items_set_updated_at();

-- 3. Explicit per-customer price lock. Default false: assigned
-- customer_catalog_items.price stays the fallback catalog price, and a
-- set min_margin_pct may reprice eligible items at load time. true
-- keeps that customer's stored price untouched.
alter table public.customer_catalog_items
  add column if not exists price_override boolean not null default false;

-- 4. Admin-only cost / list-price lookup. Separate from catalog_items
-- and customer_catalog_items so the customer catalog query cannot
-- accidentally select a cost column.
create table if not exists public.catalog_item_costs (
  catalog_item_id uuid primary key references public.catalog_items(id) on delete cascade,
  cost numeric(10,2) not null check (cost >= 0),
  updated_at timestamptz not null default now()
);

alter table public.catalog_item_costs
  add column if not exists dealer_cost numeric(10,2);

alter table public.catalog_item_costs
  add column if not exists list_price numeric(10,2);

-- Relax PR #141's NOT NULL on cost so a row can carry dealer_cost /
-- list_price before a legacy `cost` value is filled in. Existing inserts
-- that still write `cost` keep working.
alter table public.catalog_item_costs
  alter column cost drop not null;

alter table public.catalog_item_costs
  drop constraint if exists catalog_item_costs_dealer_cost_check;
alter table public.catalog_item_costs
  add constraint catalog_item_costs_dealer_cost_check
  check (dealer_cost is null or dealer_cost >= 0);

alter table public.catalog_item_costs
  drop constraint if exists catalog_item_costs_list_price_check;
alter table public.catalog_item_costs
  add constraint catalog_item_costs_list_price_check
  check (list_price is null or list_price >= 0);

alter table public.catalog_item_costs enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'catalog_item_costs'
      and policyname = 'admins full access to catalog_item_costs'
  ) then
    create policy "admins full access to catalog_item_costs"
      on public.catalog_item_costs
      for all
      using (is_admin())
      with check (is_admin());
  end if;
end $$;

grant select, insert, update, delete on public.catalog_item_costs to authenticated;
grant select, insert, update, delete on public.catalog_item_costs to service_role;

drop trigger if exists catalog_item_costs_set_updated_at on public.catalog_item_costs;
create trigger catalog_item_costs_set_updated_at
  before update on public.catalog_item_costs
  for each row execute function public.catalog_items_set_updated_at();
