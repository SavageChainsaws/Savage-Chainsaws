-- Public full-retail catalog (/catalog). NOT applied to production in
-- this PR - needs Jesse's go-ahead first, same discipline as every other
-- schema change in this app.
--
-- Live inspection (2026-12-20) confirmed catalog_items still has no
-- price column: the only prices in this feature live on
-- customer_catalog_items, which is exactly the custom-pricing path.
-- A public catalog locked at full retail therefore needs its own
-- master list price on catalog_items, independent of any customer's
-- assigned price.

alter table public.catalog_items
  add column if not exists retail_price numeric(10,2);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'catalog_items_retail_price_check'
      and conrelid = 'public.catalog_items'::regclass
  ) then
    alter table public.catalog_items
      add constraint catalog_items_retail_price_check
      check (retail_price is null or retail_price >= 0);
  end if;
end $$;

-- Backfill from the prices already assigned to customers. Today every
-- overlapping assignment shares one price per sku, so max() is that
-- shared list price; quote-on-request items stay 0.00 and keep their
-- notes. Inactive assignments still count: 26 master items currently
-- have a stored list price only on an inactive DeAngelo row.
update public.catalog_items ci
set retail_price = src.retail_price
from (
  select catalog_item_id, max(price) as retail_price
  from public.customer_catalog_items
  group by catalog_item_id
) src
where ci.id = src.catalog_item_id
  and ci.retail_price is null;

-- Public catalog submissions have no customer profile. customer_id
-- stays required for every existing submitted_via value.
alter table public.order_requests
  alter column customer_id drop not null;

alter table public.order_requests
  drop constraint if exists order_requests_submitted_via_check;

alter table public.order_requests
  add constraint order_requests_submitted_via_check
  check (submitted_via in ('link', 'order_user', 'portal', 'catalog'));

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'order_requests_customer_or_catalog_check'
      and conrelid = 'public.order_requests'::regclass
  ) then
    alter table public.order_requests
      add constraint order_requests_customer_or_catalog_check
      check (customer_id is not null or submitted_via = 'catalog');
  end if;
end $$;
