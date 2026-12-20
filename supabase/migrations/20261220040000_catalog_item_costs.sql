-- Admin-only dealer/cost figures for the customer order catalog.
-- Kept in a SEPARATE table from catalog_items / customer_catalog_items so
-- the customer-facing catalog query (lib/orderPage/catalogForCustomer.ts)
-- cannot accidentally select a cost column: those tables still have none.
-- Public / customer / order-user / link paths must never read this table.
-- NOT applied to production until Jesse's explicit go-ahead, same
-- discipline as every other schema change in this app.

create table public.catalog_item_costs (
  catalog_item_id uuid primary key references public.catalog_items(id) on delete cascade,
  cost numeric(10,2) not null check (cost >= 0),
  updated_at timestamptz not null default now()
);

alter table public.catalog_item_costs enable row level security;

create policy "admins full access to catalog_item_costs"
  on public.catalog_item_costs
  for all
  using (is_admin())
  with check (is_admin());

grant select, insert, update, delete on public.catalog_item_costs to authenticated;

create trigger catalog_item_costs_set_updated_at
  before update on public.catalog_item_costs
  for each row execute function public.catalog_items_set_updated_at();
