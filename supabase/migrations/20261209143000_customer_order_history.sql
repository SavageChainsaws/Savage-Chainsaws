-- Internal repeat-order history for the shop ( /reorder ).
--
-- NOT YET APPLIED to the live database. Apply this file once (Supabase SQL
-- editor or the migration tool) before /reorder can read or write anything.
-- The seed block itself is idempotent (ON CONFLICT / skip when lines exist)
-- and does not duplicate D'Angelo orders if that block is run again. The
-- CREATE TABLE statements are not — apply the file once.
--
-- Does not INSERT, UPDATE, or DELETE any invoices row. The only invoices
-- change is the customer SELECT policy, which hides a draft that has no PDF,
-- was never sent, and is unpaid. Every invoice that exists today still matches
-- the old policy (the two drafts already have PDFs; one of them is paid).
--
-- customer_orders / customer_order_lines are admin-only. Part numbers and
-- supplier names are stored here and must not be copied onto a customer
-- invoice. There is no customer or anon policy on these tables.
--
-- Seed payload (also at supabase/seeds/deangelo-order-history.json, kept
-- identical): links existing DeAngelo's invoices by invoice_number + the
-- customer email anthony@landtree.us, and adds SC-0061 plus Rotary order
-- 7315994 which are not invoices-table rows. If that customer is missing,
-- the seed notices and returns without writing.


create table public.customer_orders (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers(id) on delete set null,
  customer_name text not null,
  ordered_at timestamptz not null,
  source text not null check (source in ('invoice', 'seed')),
  reference text not null unique,
  supplier text,
  invoice_id uuid references public.invoices(id) on delete set null,
  notes text,
  created_at timestamptz not null default now()
);

create index customer_orders_customer_id_ordered_at_idx
  on public.customer_orders (customer_id, ordered_at desc);

create unique index customer_orders_invoice_id_key
  on public.customer_orders (invoice_id)
  where invoice_id is not null;

create table public.customer_order_lines (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.customer_orders(id) on delete cascade,
  position integer not null check (position > 0),
  product_name text not null,
  part_number text,
  oem_part_number text,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12, 2),
  line_kind text not null check (line_kind in ('part', 'labor')),
  unique (order_id, position)
);

create index customer_order_lines_order_id_idx
  on public.customer_order_lines (order_id);

alter table public.customer_orders enable row level security;
alter table public.customer_order_lines enable row level security;

create policy "admins full access to customer_orders"
  on public.customer_orders
  for all
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

create policy "admins full access to customer_order_lines"
  on public.customer_order_lines
  for all
  to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

revoke all on table public.customer_orders from public, anon;
revoke all on table public.customer_order_lines from public, anon;
grant select, insert, update, delete on public.customer_orders to authenticated;
grant select, insert, update, delete on public.customer_order_lines to authenticated;
grant all on table public.customer_orders to service_role;
grant all on table public.customer_order_lines to service_role;

-- Hide an unsent, unpaid draft that has no PDF from the customer portal.
-- Replaces the previous SELECT policy with the same ownership predicate
-- plus that extra exclusion. Permissive policies are OR'd, so this has to
-- replace the old policy rather than sit beside it.
drop policy if exists "customers read own invoices" on public.invoices;
create policy "customers read own invoices" on public.invoices
  for select
  using (
    (
      (unit_id in (
        select u.id
        from units u
        join customers c on c.id = u.customer_id
        where c.auth_user_id = (select auth.uid())
      ))
      or (customer_id in (
        select c.id
        from customers c
        where c.auth_user_id = (select auth.uid())
      ))
    )
    and not (
      status = 'draft'
      and pdf_url is null
      and sent_at is null
      and paid_at is null
    )
  );

-- Idempotent D'Angelo seed. Invoice-sourced orders are skipped when that
-- invoice number is not already on this customer. Seed-only orders
-- (SC-0061, Rotary-7315994) do not create an invoices row.
do $body$
declare
  v_customer_id uuid;
  v_customer_name text;
  v_seed jsonb := $deangelo_seed$
{
  "customer_email": "anthony@landtree.us",
  "orders": [
    {
      "reference": "SC-0013",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "PARTS UPGRADE ON PCW4000", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 125, "line_kind": "part"},
        {"product_name": "TUNE UP KIT", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 30.97, "line_kind": "part"},
        {"product_name": "INSTALL PARTS UP GRADE", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 90, "line_kind": "labor"},
        {"product_name": "TUNE UP", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 45, "line_kind": "labor"}
      ]
    },
    {
      "reference": "SC-0016",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "Kit spring washer", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 16, "line_kind": "part"},
        {"product_name": "GASKET", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 3.25, "line_kind": "part"},
        {"product_name": "VALVE ADJUSTMENT", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 32, "line_kind": "labor"},
        {"product_name": "DRIVE TUBE REPAIR", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 25, "line_kind": "labor"}
      ]
    },
    {
      "reference": "SC-0024",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "Pole Saw Chain", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 29, "line_kind": "part"}
      ]
    },
    {
      "reference": "SC-0046",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "Check Unit", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 75.15, "line_kind": "labor"}
      ]
    },
    {
      "reference": "SC-0047",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "Check Unit", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 50.1, "line_kind": "labor"}
      ]
    },
    {
      "reference": "SC-0048",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "Two Chainsaws Rental", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 140, "line_kind": "labor"},
        {"product_name": "Service Call", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 75, "line_kind": "labor"}
      ]
    },
    {
      "reference": "SC-0049",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "Cylinder W/ Piston", "part_number": "1144 020 1202", "oem_part_number": null, "quantity": 1, "unit_price": 398, "line_kind": "part"},
        {"product_name": "Set of Gaskets", "part_number": "1144 007 1601", "oem_part_number": null, "quantity": 1, "unit_price": 55, "line_kind": "part"},
        {"product_name": "Needle Cage MS661CM", "part_number": "9512 003 3286", "oem_part_number": null, "quantity": 1, "unit_price": 15, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "1144 140 4402", "oem_part_number": null, "quantity": 1, "unit_price": 22, "line_kind": "part"},
        {"product_name": "Pick Up Body", "part_number": "0000 350 3518", "oem_part_number": null, "quantity": 1, "unit_price": 8, "line_kind": "part"},
        {"product_name": "Spark Plug", "part_number": "BPMR7A", "oem_part_number": null, "quantity": 1, "unit_price": 9, "line_kind": "part"},
        {"product_name": "Replace Cylinder And Piston", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 100.2, "line_kind": "labor"},
        {"product_name": "Shop Materials", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 6.99, "line_kind": "labor"}
      ]
    },
    {
      "reference": "SC-0050",
      "source": "invoice",
      "supplier": null,
      "ordered_at": null,
      "notes": null,
      "lines": [
        {"product_name": "Ms 460 Rebtal", "part_number": null, "oem_part_number": null, "quantity": 1, "unit_price": 90, "line_kind": "labor"}
      ]
    },
    {
      "reference": "SC-0061",
      "source": "seed",
      "supplier": "Rotary",
      "ordered_at": "2026-12-09T16:00:00Z",
      "notes": "Customer invoice SC-0061 dated December 9, 2026. Not an invoices-table row (the draft was never created in the app). Rotary order 7321839, PO DE ANGELO, shipments PK4543210 (Georgia) and PK1356996 (Virginia). Prices are the SC-0061 customer prices. Chain 3/8 LP .050 55DL is on the customer invoice but not on these packing lists, so its part number is blank. Dealer catalog 50-8040 shipped on the packing list and is not a customer line. Supplier name and part numbers are internal only.",
      "lines": [
        {"product_name": "20\" Bar .325 .050 81DL", "part_number": "35-9722320", "oem_part_number": null, "quantity": 1, "unit_price": 38.99, "line_kind": "part"},
        {"product_name": "Chain .325 .050 81DL", "part_number": "34-7324081", "oem_part_number": null, "quantity": 2, "unit_price": 22.99, "line_kind": "part"},
        {"product_name": "Chain 3/8 .050 114DL", "part_number": "34-7424114", "oem_part_number": "33 RS 114", "quantity": 1, "unit_price": 30.56, "line_kind": "part"},
        {"product_name": "Chain 3/8 LP .050 55DL", "part_number": null, "oem_part_number": null, "quantity": 2, "unit_price": 15.65, "line_kind": "part"},
        {"product_name": "Notch Wirecore Flipline with Glide Rope Grab", "part_number": "43-17710", "oem_part_number": "99322", "quantity": 1, "unit_price": 219.99, "line_kind": "part"},
        {"product_name": "Notch Quick Cinch Chainsaw Lanyard", "part_number": "43-17742", "oem_part_number": "NQCCL-17MM", "quantity": 1, "unit_price": 33.99, "line_kind": "part"},
        {"product_name": "Technora Prusik, 32\"", "part_number": "43-16776", "oem_part_number": null, "quantity": 1, "unit_price": 27.99, "line_kind": "part"},
        {"product_name": "Throw Line Kit", "part_number": "43-17360", "oem_part_number": "ROT-THROWKIT12", "quantity": 1, "unit_price": 100.99, "line_kind": "part"},
        {"product_name": "Triple-Locking Carabiner, aluminum", "part_number": "43-16789", "oem_part_number": null, "quantity": 3, "unit_price": 13.99, "line_kind": "part"}
      ]
    },
    {
      "reference": "Rotary-7315994",
      "source": "seed",
      "supplier": "Rotary",
      "ordered_at": "2026-11-27T16:00:00Z",
      "notes": "Rotary order 7315994, PO DEANGELOS, order date 2026-11-27. One customer order shipped from two warehouses: PK1356323 (Virginia) and PK4539005 (Georgia). Lines are the quantities those packing lists show as shipped, combined once (a line marked Ship From the other warehouse is the same line, not a second order). Rotary invoices IN29495994 and IN29497472 are the supplier's bills to Savage Chainsaws. Those dealer costs are not customer prices, so unit_price is null. Product names are customer-safe; the supplier name and part numbers stay on this internal record.",
      "lines": [
        {"product_name": "3/8 STD .050 20\" Bar", "part_number": "35-9732320", "oem_part_number": null, "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": ".325 .063 18\" Bar", "part_number": "35-9724318", "oem_part_number": null, "quantity": 2, "unit_price": null, "line_kind": "part"},
        {"product_name": "3/8 LP .050 18\" Bar", "part_number": "35-9112118", "oem_part_number": null, "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": ".063 .325 74 Link Chain", "part_number": "34-7344074", "oem_part_number": null, "quantity": 2, "unit_price": null, "line_kind": "part"},
        {"product_name": ".050 3/8 STD 72 Link Chain", "part_number": "34-7424072", "oem_part_number": null, "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": ".050 3/8 LP 62 Link Chain", "part_number": "34-7224062", "oem_part_number": null, "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": ".050 3/8 STD 84 Link Chain", "part_number": "34-7424084", "oem_part_number": null, "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": "Starter Rope with Handle", "part_number": "25-13098", "oem_part_number": "1122 190 3400", "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": "Carburetor", "part_number": "22-16471", "oem_part_number": "16100-Z0Y-M42", "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": "Intake Gasket", "part_number": "23-10482", "oem_part_number": "16221-883-800", "quantity": 10, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "27-15875", "oem_part_number": "4144-124-2800", "quantity": 4, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "39-16020", "oem_part_number": "1141-120-1604", "quantity": 2, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "39-16828", "oem_part_number": "1144-140-4400", "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "39-12306", "oem_part_number": "1123 120 1612", "quantity": 2, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "27-14085", "oem_part_number": "4180-120-1800B", "quantity": 4, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "39-17766", "oem_part_number": "1137-120-1604", "quantity": 4, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter Panel", "part_number": "19-15855", "oem_part_number": "4180 141 0300B", "quantity": 4, "unit_price": null, "line_kind": "part"},
        {"product_name": "Air Filter", "part_number": "39-16159", "oem_part_number": "1145-140-4400", "quantity": 4, "unit_price": null, "line_kind": "part"},
        {"product_name": ".050 3/8 LP 55 Link Chain", "part_number": "34-7224055", "oem_part_number": null, "quantity": 2, "unit_price": null, "line_kind": "part"},
        {"product_name": ".050 3/8 STD 114 Link Chain", "part_number": "34-7424114", "oem_part_number": "33 RS 114", "quantity": 1, "unit_price": null, "line_kind": "part"},
        {"product_name": "Bar and Chain Oil", "part_number": "33-15091", "oem_part_number": null, "quantity": 4, "unit_price": null, "line_kind": "part"}
      ]
    }
  ]
}

$deangelo_seed$;
  v_order jsonb;
  v_line jsonb;
  v_order_id uuid;
  v_invoice_id uuid;
  v_ordered_at timestamptz;
  v_name text;
  v_pos integer;
begin
  select c.id, c.name into v_customer_id, v_customer_name
  from public.customers c
  where lower(c.email) = lower(v_seed->>'customer_email')
  order by c.created_at
  limit 1;

  if v_customer_id is null then
    select c.id, c.name into v_customer_id, v_customer_name
    from public.customers c
    where c.name ilike '%deangelo%'
    order by c.created_at
    limit 1;
  end if;

  if v_customer_id is null then
    raise notice 'customer order history seed skipped: no DeAngelo customer';
    return;
  end if;

  for v_order in select value from jsonb_array_elements(v_seed->'orders')
  loop
    v_invoice_id := null;
    v_ordered_at := null;
    v_name := v_customer_name;

    if coalesce(v_order->>'source', '') = 'invoice' then
      select i.id, i.created_at, coalesce(nullif(i.customer_name, ''), v_customer_name)
        into v_invoice_id, v_ordered_at, v_name
      from public.invoices i
      where i.invoice_number = v_order->>'reference'
        and i.customer_id = v_customer_id
      limit 1;
      if v_invoice_id is null then
        raise notice 'customer order history seed skipped invoice % (not on this customer)', v_order->>'reference';
        continue;
      end if;
    else
      v_ordered_at := (v_order->>'ordered_at')::timestamptz;
    end if;

    insert into public.customer_orders (
      customer_id, customer_name, ordered_at, source, reference, supplier, invoice_id, notes
    ) values (
      v_customer_id,
      v_name,
      v_ordered_at,
      v_order->>'source',
      v_order->>'reference',
      nullif(v_order->>'supplier', ''),
      v_invoice_id,
      nullif(v_order->>'notes', '')
    )
    on conflict (reference) do nothing;

    select o.id into v_order_id
    from public.customer_orders o
    where o.reference = v_order->>'reference';

    if v_order_id is null then
      continue;
    end if;

    if exists (select 1 from public.customer_order_lines l where l.order_id = v_order_id) then
      continue;
    end if;

    v_pos := 0;
    for v_line in select value from jsonb_array_elements(v_order->'lines')
    loop
      v_pos := v_pos + 1;
      insert into public.customer_order_lines (
        order_id, position, product_name, part_number, oem_part_number, quantity, unit_price, line_kind
      ) values (
        v_order_id,
        v_pos,
        v_line->>'product_name',
        nullif(v_line->>'part_number', ''),
        nullif(v_line->>'oem_part_number', ''),
        (v_line->>'quantity')::integer,
        case
          when v_line->'unit_price' is null or jsonb_typeof(v_line->'unit_price') = 'null' then null
          else (v_line->>'unit_price')::numeric
        end,
        v_line->>'line_kind'
      );
    end loop;
  end loop;
end
$body$;
