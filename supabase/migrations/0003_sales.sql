-- Step 3: counter billing. Money in integer paise. Bills are never edited or deleted.
-- Invoice numbers look like S2627-000001 (S + financial year + 6 digits = 12 characters).

create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  phone text not null unique check (phone ~ '^[0-9]{10}$'),
  name text,
  created_at timestamptz not null default now()
);

-- One counter per financial year. Only the sale function touches it (no policies, no grants).
create table if not exists public.invoice_counters (
  fy text primary key,
  last_no integer not null default 0
);

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  invoice_no text not null unique check (char_length(invoice_no) <= 16),
  fy text not null,
  sale_date timestamptz not null default now(),
  customer_id uuid references public.customers(id),
  customer_name text,
  customer_phone text,
  channel text not null check (channel in ('shop','website','whatsapp','instagram','marketplace')),
  subtotal_paise integer not null default 0,
  item_discount_paise integer not null default 0,
  bill_discount_paise integer not null default 0,
  total_paise integer not null default 0,
  status text not null default 'completed' check (status in ('completed','cancelled')),
  cancelled_at timestamptz,
  cancel_reason text,
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists sales_date_idx on public.sales(sale_date desc);

create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id),
  line_no integer not null,
  variant_id uuid not null references public.variants(id),
  product_name text not null,
  size text not null default '',
  colour text not null default '',
  sku text not null,
  barcode text not null,
  hsn_code text,
  qty integer not null check (qty > 0),
  mrp_paise integer not null,
  unit_price_paise integer not null,
  line_discount_paise integer not null default 0 check (line_discount_paise >= 0),
  bill_discount_share_paise integer not null default 0 check (bill_discount_share_paise >= 0),
  line_total_paise integer not null check (line_total_paise >= 0),
  unique (sale_id, line_no)
);
create index if not exists sale_items_sale_idx on public.sale_items(sale_id);

-- Cost of each sold item, kept apart so cashiers cannot see it (owner only, for profit reports)
create table if not exists public.sale_item_costs (
  sale_item_id uuid primary key references public.sale_items(id),
  unit_cost_paise integer not null default 0
);

create table if not exists public.payments (
  id bigint generated always as identity primary key,
  sale_id uuid not null references public.sales(id),
  mode text not null check (mode in ('cash','upi','card','credit')),
  amount_paise integer not null check (amount_paise > 0),
  reference text
);
create index if not exists payments_sale_idx on public.payments(sale_id);

alter table public.customers enable row level security;
alter table public.invoice_counters enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.sale_item_costs enable row level security;
alter table public.payments enable row level security;

drop policy if exists "read customers" on public.customers;
create policy "read customers" on public.customers for select to authenticated using (true);
drop policy if exists "read sales" on public.sales;
create policy "read sales" on public.sales for select to authenticated using (true);
drop policy if exists "read sale items" on public.sale_items;
create policy "read sale items" on public.sale_items for select to authenticated using (true);
drop policy if exists "read payments" on public.payments;
create policy "read payments" on public.payments for select to authenticated using (true);
drop policy if exists "owner reads sale costs" on public.sale_item_costs;
create policy "owner reads sale costs" on public.sale_item_costs for select to authenticated using (public.is_owner());
-- No insert/update/delete policies anywhere here: only the functions below can write.

grant select on public.customers, public.sales, public.sale_items, public.payments, public.sale_item_costs to authenticated;
revoke all on public.customers, public.invoice_counters, public.sales, public.sale_items,
              public.sale_item_costs, public.payments from anon;

-- Create a bill: ONE transaction for invoice number, items, discounts, payments and stock.
create or replace function public.create_sale(
  p_items jsonb, p_payments jsonb, p_bill_discount_paise integer,
  p_customer_phone text, p_customer_name text, p_channel text, p_note text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_now timestamp; v_start integer; v_fy text; v_no integer; v_invoice text;
  v_sale_id uuid; v_cust uuid; v_cname text; v_phone text;
  v_item jsonb; v_pay jsonb; r record; r2 record;
  v_vid uuid; v_qty integer; v_disc bigint; v_gross bigint; v_cost integer; v_item_id uuid; v_line integer := 0;
  v_subtotal bigint := 0; v_item_disc bigint := 0; v_net bigint; v_total bigint;
  v_bill_disc bigint := coalesce(p_bill_discount_paise, 0);
  v_left bigint; v_share bigint;
  v_mode text; v_amt bigint; v_paid bigint := 0;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  if p_channel is null or p_channel not in ('shop','website','whatsapp','instagram','marketplace') then
    raise exception 'Invalid sales channel';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'The bill has no items';
  end if;
  if (select count(distinct value->>'variant_id') from jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) then
    raise exception 'The same item appears twice in the bill';
  end if;

  -- Customer (optional, by phone)
  v_phone := regexp_replace(coalesce(p_customer_phone, ''), '\D', '', 'g');
  if v_phone <> '' then
    if length(v_phone) > 10 then v_phone := right(v_phone, 10); end if;
    if length(v_phone) < 10 then raise exception 'Phone number must have 10 digits'; end if;
    insert into public.customers(phone, name)
    values (v_phone, nullif(trim(coalesce(p_customer_name, '')), ''))
    on conflict (phone) do update set name = coalesce(excluded.name, public.customers.name)
    returning id, name into v_cust, v_cname;
  end if;

  -- Invoice number: sequential per financial year (April to March). A failed sale rolls this back, so no gaps.
  v_now := now() at time zone 'Asia/Kolkata';
  v_start := case when extract(month from v_now) >= 4 then extract(year from v_now)::integer
                  else extract(year from v_now)::integer - 1 end;
  v_fy := lpad((v_start % 100)::text, 2, '0') || lpad(((v_start + 1) % 100)::text, 2, '0');
  insert into public.invoice_counters(fy, last_no) values (v_fy, 1)
  on conflict (fy) do update set last_no = public.invoice_counters.last_no + 1
  returning last_no into v_no;
  v_invoice := 'S' || v_fy || '-' || lpad(v_no::text, 6, '0');

  insert into public.sales(invoice_no, fy, customer_id, customer_name, customer_phone, channel, note)
  values (v_invoice, v_fy, v_cust, v_cname, nullif(v_phone, ''), p_channel, nullif(trim(coalesce(p_note, '')), ''))
  returning id into v_sale_id;

  -- Items: lock each variant row (in a fixed order to avoid deadlocks), block overselling
  for v_item in
    select value from jsonb_array_elements(p_items) order by value->>'variant_id'
  loop
    v_vid := (v_item->>'variant_id')::uuid;
    v_qty := (v_item->>'qty')::integer;
    v_disc := coalesce((v_item->>'discount_paise')::bigint, 0);
    if v_qty is null or v_qty < 1 then raise exception 'Quantity must be at least 1'; end if;

    select v.id, v.size, v.colour, v.sku, v.barcode, v.mrp_paise, v.selling_price_paise, v.stock,
           p.name as pname, p.hsn_code as hsn
      into r
      from public.variants v join public.products p on p.id = v.product_id
     where v.id = v_vid and v.active
       for update of v;
    if not found then raise exception 'Item not found or no longer active'; end if;
    if r.stock < v_qty then
      raise exception 'Not enough stock for % % % (% in stock)', r.pname, r.size, r.colour, r.stock;
    end if;

    v_gross := v_qty::bigint * r.selling_price_paise;
    if v_disc < 0 or v_disc > v_gross then
      raise exception 'Discount on % is more than the item amount', r.pname;
    end if;

    v_line := v_line + 1;
    insert into public.sale_items(sale_id, line_no, variant_id, product_name, size, colour, sku, barcode, hsn_code,
                                  qty, mrp_paise, unit_price_paise, line_discount_paise, line_total_paise)
    values (v_sale_id, v_line, r.id, r.pname, r.size, r.colour, r.sku, r.barcode, r.hsn,
            v_qty, r.mrp_paise, r.selling_price_paise, v_disc, v_gross - v_disc)
    returning id into v_item_id;

    select coalesce(purchase_cost_paise, 0) into v_cost from public.variant_costs where variant_id = r.id;
    insert into public.sale_item_costs(sale_item_id, unit_cost_paise) values (v_item_id, coalesce(v_cost, 0));

    update public.variants set stock = stock - v_qty where id = r.id;
    insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
    values (r.id, -v_qty, r.stock - v_qty, 'sale', v_invoice);

    v_subtotal := v_subtotal + v_gross;
    v_item_disc := v_item_disc + v_disc;
  end loop;

  -- Bill discount: share it across lines in proportion to their value (needed for GST per line in Step 4)
  v_net := v_subtotal - v_item_disc;
  if v_bill_disc < 0 or v_bill_disc > v_net then
    raise exception 'Bill discount is more than the bill amount';
  end if;
  if v_bill_disc > 0 then
    v_left := v_bill_disc;
    for r2 in select id, line_total_paise from public.sale_items where sale_id = v_sale_id order by line_no loop
      v_share := floor(v_bill_disc::numeric * r2.line_total_paise / v_net);
      update public.sale_items
         set bill_discount_share_paise = v_share, line_total_paise = line_total_paise - v_share
       where id = r2.id;
      v_left := v_left - v_share;
    end loop;
    if v_left > 0 then
      for r2 in
        select id, (line_total_paise + bill_discount_share_paise) as orig
          from public.sale_items where sale_id = v_sale_id order by line_no
      loop
        exit when v_left <= 0;
        if (v_bill_disc::numeric * r2.orig) % v_net <> 0 then
          update public.sale_items
             set bill_discount_share_paise = bill_discount_share_paise + 1, line_total_paise = line_total_paise - 1
           where id = r2.id;
          v_left := v_left - 1;
        end if;
      end loop;
    end if;
  end if;

  v_total := v_net - v_bill_disc;
  if v_total <= 0 then raise exception 'Bill total must be more than zero'; end if;

  update public.sales
     set subtotal_paise = v_subtotal, item_discount_paise = v_item_disc,
         bill_discount_paise = v_bill_disc, total_paise = v_total
   where id = v_sale_id;

  -- Payments must add up exactly to the total
  for v_pay in select value from jsonb_array_elements(coalesce(p_payments, '[]'::jsonb)) loop
    v_mode := v_pay->>'mode';
    v_amt := (v_pay->>'amount_paise')::bigint;
    if v_mode is null or v_mode not in ('cash','upi','card','credit') then raise exception 'Invalid payment mode'; end if;
    if v_amt is null or v_amt <= 0 then raise exception 'Payment amount must be more than zero'; end if;
    if v_mode = 'credit' and v_cust is null then raise exception 'Customer phone is required for credit sales'; end if;
    insert into public.payments(sale_id, mode, amount_paise, reference)
    values (v_sale_id, v_mode, v_amt, nullif(trim(coalesce(v_pay->>'reference', '')), ''));
    v_paid := v_paid + v_amt;
  end loop;
  if v_paid <> v_total then
    raise exception 'Payments (Rs %) do not match the bill total (Rs %). Refresh the page and try again.',
      to_char(v_paid / 100.0, 'FM9999990.00'), to_char(v_total / 100.0, 'FM9999990.00');
  end if;

  return jsonb_build_object('sale_id', v_sale_id, 'invoice_no', v_invoice, 'total_paise', v_total);
end $$;

-- Cancel a bill (owner only). The bill stays on record, its number is never reused, stock is put back.
create or replace function public.cancel_sale(p_sale_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare s record; r record; v_stock integer;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Please give a reason'; end if;
  select id, invoice_no, status into s from public.sales where id = p_sale_id for update;
  if not found then raise exception 'Bill not found'; end if;
  if s.status = 'cancelled' then raise exception 'This bill is already cancelled'; end if;
  for r in select variant_id, qty from public.sale_items where sale_id = p_sale_id order by variant_id loop
    update public.variants set stock = stock + r.qty where id = r.variant_id returning stock into v_stock;
    insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
    values (r.variant_id, r.qty, v_stock, 'return', 'Cancelled ' || s.invoice_no);
  end loop;
  update public.sales set status = 'cancelled', cancelled_at = now(), cancel_reason = trim(p_reason) where id = p_sale_id;
end $$;

revoke execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text) from public, anon;
revoke execute on function public.cancel_sale(uuid, text) from public, anon;
grant execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text) to authenticated;
grant execute on function public.cancel_sale(uuid, text) to authenticated;
