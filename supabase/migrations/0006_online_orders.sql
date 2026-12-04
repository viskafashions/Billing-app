-- Step 6: online orders. Stock is reserved when an order is placed; the invoice is made by the same
-- create_sale function the counter uses (Billing screen opened from the order).
-- Money in integer paise. Shipping charge is tax-inclusive, like prices.

-- ---------- Reservation, shipping settings, shipping columns on bills ----------
alter table public.variants add column if not exists reserved integer not null default 0 check (reserved >= 0);

alter table public.shop_settings
  add column if not exists shipping_gst_mode text not null default 'highest' check (shipping_gst_mode in ('none','fixed','highest')),
  add column if not exists shipping_gst_rate numeric(5,2) not null default 18 check (shipping_gst_rate >= 0 and shipping_gst_rate <= 100);

alter table public.sales
  add column if not exists shipping_paise integer not null default 0,
  add column if not exists shipping_gst_rate numeric(5,2) not null default 0,
  add column if not exists shipping_taxable_paise integer not null default 0,
  add column if not exists shipping_gst_paise integer not null default 0;

-- ---------- Orders ----------
create table if not exists public.order_counters (
  fy text primary key,
  last_no integer not null default 0
);
alter table public.order_counters enable row level security;  -- no policies: only functions use it

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique check (char_length(order_no) <= 16),
  fy text not null,
  order_date timestamptz not null default now(),
  channel text not null check (channel in ('shop','website','whatsapp','instagram','marketplace')),
  customer_id uuid references public.customers(id),
  customer_name text not null,
  customer_phone text not null,
  address text not null,
  city text,
  pincode text,
  state_code text not null check (state_code ~ '^[0-9]{2}$'),
  payment_type text not null check (payment_type in ('cod','prepaid')),
  shipping_paise integer not null default 0 check (shipping_paise >= 0),
  courier text,
  tracking_no text,
  status text not null default 'new' check (status in ('new','packed','shipped','delivered','returned','cancelled')),
  cancel_reason text,
  note text,
  sale_id uuid references public.sales(id),
  cod_received_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists orders_status_idx on public.orders(status, order_date desc);
create unique index if not exists orders_sale_uq on public.orders(sale_id) where sale_id is not null;

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id),
  variant_id uuid not null references public.variants(id),
  qty integer not null check (qty > 0),
  unit_price_paise integer not null,
  unique (order_id, variant_id)
);
create index if not exists order_items_order_idx on public.order_items(order_id);

alter table public.orders enable row level security;
alter table public.order_items enable row level security;
drop policy if exists "read orders" on public.orders;
create policy "read orders" on public.orders for select to authenticated using (true);
drop policy if exists "read order items" on public.order_items;
create policy "read order items" on public.order_items for select to authenticated using (true);
-- No write policies: orders change only through the functions below.

grant select on public.orders, public.order_items to authenticated;
revoke all on public.orders, public.order_items, public.order_counters from anon;

-- ---------- Stock changes by hand may not cut into reserved stock ----------
create or replace function public.adjust_stock(p_variant_id uuid, p_qty_change integer, p_reason text, p_note text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_stock integer; v_res integer;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if p_qty_change = 0 then raise exception 'Quantity change cannot be zero'; end if;
  if p_reason not in ('opening','adjustment','damage') then raise exception 'Reason not allowed here'; end if;
  select stock, reserved into v_stock, v_res from public.variants where id = p_variant_id for update;
  if not found then raise exception 'Item not found'; end if;
  if v_stock + p_qty_change < 0 then raise exception 'Stock cannot go below zero (current stock is %)', v_stock; end if;
  if v_stock + p_qty_change < v_res then
    raise exception 'Stock cannot go below the % piece(s) reserved for online orders', v_res;
  end if;
  update public.variants set stock = v_stock + p_qty_change where id = p_variant_id;
  insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
  values (p_variant_id, p_qty_change, v_stock + p_qty_change, p_reason, p_note);
  return v_stock + p_qty_change;
end $$;

-- ---------- Place an order: reserves stock ----------
-- p_items: [{ "variant_id": "...", "qty": 2 }]
create or replace function public.create_order(
  p_customer_phone text, p_customer_name text, p_address text, p_city text, p_pincode text, p_state_code text,
  p_channel text, p_payment_type text, p_shipping_paise integer, p_courier text, p_note text, p_items jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_phone text; v_cust uuid; v_name text;
  v_now timestamp; v_start integer; v_fy text; v_no integer; v_order_no text; v_oid uuid;
  v_item jsonb; v_vid uuid; v_qty integer; r record;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  v_phone := regexp_replace(coalesce(p_customer_phone, ''), '\D', '', 'g');
  if length(v_phone) > 10 then v_phone := right(v_phone, 10); end if;
  if length(v_phone) <> 10 then raise exception 'Customer phone must have 10 digits'; end if;
  v_name := nullif(trim(coalesce(p_customer_name, '')), '');
  if v_name is null then raise exception 'Customer name is required'; end if;
  if nullif(trim(coalesce(p_address, '')), '') is null then raise exception 'Delivery address is required'; end if;
  if p_state_code is null or p_state_code !~ '^[0-9]{2}$' then raise exception 'Choose the delivery state'; end if;
  if p_channel is null or p_channel not in ('shop','website','whatsapp','instagram','marketplace') then
    raise exception 'Invalid sales channel';
  end if;
  if p_payment_type is null or p_payment_type not in ('cod','prepaid') then raise exception 'Choose COD or prepaid'; end if;
  if coalesce(p_shipping_paise, 0) < 0 then raise exception 'Shipping charge cannot be negative'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'The order has no items';
  end if;
  if (select count(distinct value->>'variant_id') from jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) then
    raise exception 'The same item appears twice in the order';
  end if;

  insert into public.customers(phone, name) values (v_phone, v_name)
  on conflict (phone) do update set name = coalesce(excluded.name, public.customers.name)
  returning id into v_cust;

  v_now := now() at time zone 'Asia/Kolkata';
  v_start := case when extract(month from v_now) >= 4 then extract(year from v_now)::integer
                  else extract(year from v_now)::integer - 1 end;
  v_fy := lpad((v_start % 100)::text, 2, '0') || lpad(((v_start + 1) % 100)::text, 2, '0');
  insert into public.order_counters(fy, last_no) values (v_fy, 1)
  on conflict (fy) do update set last_no = public.order_counters.last_no + 1
  returning last_no into v_no;
  v_order_no := 'O' || v_fy || '-' || lpad(v_no::text, 6, '0');

  insert into public.orders(order_no, fy, channel, customer_id, customer_name, customer_phone, address, city, pincode,
                            state_code, payment_type, shipping_paise, courier, note)
  values (v_order_no, v_fy, p_channel, v_cust, v_name, v_phone, trim(p_address),
          nullif(trim(coalesce(p_city, '')), ''), nullif(trim(coalesce(p_pincode, '')), ''),
          p_state_code, p_payment_type, coalesce(p_shipping_paise, 0),
          nullif(trim(coalesce(p_courier, '')), ''), nullif(trim(coalesce(p_note, '')), ''))
  returning id into v_oid;

  for v_item in select value from jsonb_array_elements(p_items) order by value->>'variant_id' loop
    v_vid := (v_item->>'variant_id')::uuid;
    v_qty := (v_item->>'qty')::integer;
    if v_qty is null or v_qty < 1 then raise exception 'Quantity must be at least 1'; end if;
    select v.id, v.size, v.colour, v.stock, v.reserved, v.selling_price_paise, p.name as pname
      into r
      from public.variants v join public.products p on p.id = v.product_id
     where v.id = v_vid and v.active
       for update of v;
    if not found then raise exception 'Item not found or no longer active'; end if;
    if r.stock - r.reserved < v_qty then
      raise exception 'Not enough stock for % % % (% available)', r.pname, r.size, r.colour, r.stock - r.reserved;
    end if;
    update public.variants set reserved = reserved + v_qty where id = r.id;
    insert into public.order_items(order_id, variant_id, qty, unit_price_paise)
    values (v_oid, r.id, v_qty, r.selling_price_paise);
  end loop;

  return jsonb_build_object('order_id', v_oid, 'order_no', v_order_no);
end $$;

-- ---------- Courier, tracking and status ----------
create or replace function public.update_order(p_order_id uuid, p_status text, p_courier text, p_tracking text)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'cancelled' then raise exception 'This order is cancelled'; end if;
  if p_status is not null then
    if p_status not in ('new','packed','shipped','delivered','returned') then raise exception 'Invalid status'; end if;
    if p_status in ('shipped','delivered','returned') and o.sale_id is null then
      raise exception 'Create the invoice before marking the order as %', p_status;
    end if;
  end if;
  update public.orders
     set status = coalesce(p_status, status),
         courier = case when p_courier is null then courier else nullif(trim(p_courier), '') end,
         tracking_no = case when p_tracking is null then tracking_no else nullif(trim(p_tracking), '') end
   where id = p_order_id;
end $$;

-- ---------- Cancel an order that has no invoice yet: releases the stock ----------
create or replace function public.cancel_order(p_order_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare o record; ro record;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Please give a reason'; end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if o.status = 'cancelled' then raise exception 'This order is already cancelled'; end if;
  if o.sale_id is not null then raise exception 'This order has an invoice. Cancel the bill instead (owner only).'; end if;
  for ro in select variant_id, qty from public.order_items where order_id = p_order_id order by variant_id loop
    update public.variants set reserved = greatest(reserved - ro.qty, 0) where id = ro.variant_id;
  end loop;
  update public.orders set status = 'cancelled', cancel_reason = trim(p_reason) where id = p_order_id;
end $$;

-- ---------- COD: the courier has paid you ----------
-- A COD invoice is recorded as "customer owes" until the money arrives. This clears it.
create or replace function public.mark_cod_received(p_order_id uuid, p_mode text)
returns void language plpgsql security definer set search_path = public as $$
declare o record; v_amt bigint;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if o.payment_type <> 'cod' then raise exception 'This is not a COD order'; end if;
  if o.sale_id is null then raise exception 'Create the invoice first'; end if;
  if o.cod_received_at is not null then raise exception 'COD amount was already marked as received'; end if;
  select coalesce(sum(amount_paise), 0) into v_amt from public.payments where sale_id = o.sale_id and mode = 'credit';
  if v_amt <= 0 then raise exception 'There is no COD amount to receive on this invoice'; end if;
  perform public.record_customer_payment(o.customer_id, v_amt::integer, p_mode, 'COD ' || o.order_no);
  update public.orders set cod_received_at = now() where id = p_order_id;
end $$;

-- ---------- Bill function (replaces the Step 5 version) ----------
drop function if exists public.create_sale(jsonb, jsonb, integer, text, text, text, text, text, uuid);

create or replace function public.create_sale(
  p_items jsonb, p_payments jsonb, p_bill_discount_paise integer,
  p_customer_phone text, p_customer_name text, p_channel text, p_note text,
  p_place_of_supply text default null,
  p_credit_note_id uuid default null,
  p_shipping_paise integer default 0,
  p_pay_rest_mode text default null,
  p_order_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s record;
  v_now timestamp; v_start integer; v_fy text; v_no integer; v_invoice text;
  v_sale_id uuid; v_cust uuid; v_cname text; v_phone text;
  v_pos text; v_inter boolean; v_rate numeric;
  v_item jsonb; v_pay jsonb; r record; r2 record;
  v_vid uuid; v_qty integer; v_disc bigint; v_gross bigint; v_cost integer; v_item_id uuid; v_line integer := 0;
  v_subtotal bigint := 0; v_item_disc bigint := 0; v_net bigint; v_total bigint;
  v_bill_disc bigint := coalesce(p_bill_discount_paise, 0);
  v_left bigint; v_share bigint;
  v_taxable bigint; v_gst bigint; v_cgst bigint; v_sgst bigint; v_igst bigint;
  t_taxable bigint := 0; t_cgst bigint := 0; t_sgst bigint := 0; t_igst bigint := 0;
  v_mode text; v_amt bigint; v_paid bigint := 0;
  cn record; v_cn_bal bigint; v_cn_apply bigint := 0;
  o record; ro record;
  v_ship bigint := coalesce(p_shipping_paise, 0); v_ship_rate numeric := 0;
  v_ship_taxable bigint := 0; v_ship_gst bigint := 0; v_ship_cgst bigint := 0; v_ship_sgst bigint := 0; v_ship_igst bigint := 0;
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

  select * into s from public.shop_settings where id = 1;
  if not found then raise exception 'Shop settings are missing. Open Settings first.'; end if;
  if v_ship < 0 then raise exception 'Shipping charge cannot be negative'; end if;
  if p_pay_rest_mode is not null and p_pay_rest_mode not in ('cash','upi','card','credit') then
    raise exception 'Invalid payment mode';
  end if;

  -- Online order: lock it, then release its stock reservation (same transaction, so any failure puts it back)
  if p_order_id is not null then
    select * into o from public.orders where id = p_order_id for update;
    if not found then raise exception 'Order not found'; end if;
    if o.sale_id is not null then raise exception 'This order already has an invoice'; end if;
    if o.status = 'cancelled' then raise exception 'This order is cancelled'; end if;
    for ro in select variant_id, qty from public.order_items where order_id = p_order_id order by variant_id loop
      update public.variants set reserved = greatest(reserved - ro.qty, 0) where id = ro.variant_id;
    end loop;
  end if;
  v_pos := coalesce(nullif(trim(coalesce(p_place_of_supply, '')), ''), s.state_code);
  if v_pos !~ '^[0-9]{2}$' then raise exception 'Invalid place of supply'; end if;
  v_inter := (s.gst_scheme = 'regular' and v_pos <> s.state_code);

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

  -- Invoice number: sequential per financial year. A failed sale rolls back, so no gaps.
  v_now := now() at time zone 'Asia/Kolkata';
  v_start := case when extract(month from v_now) >= 4 then extract(year from v_now)::integer
                  else extract(year from v_now)::integer - 1 end;
  v_fy := lpad((v_start % 100)::text, 2, '0') || lpad(((v_start + 1) % 100)::text, 2, '0');
  insert into public.invoice_counters(fy, last_no) values (v_fy, 1)
  on conflict (fy) do update set last_no = public.invoice_counters.last_no + 1
  returning last_no into v_no;
  v_invoice := 'S' || v_fy || '-' || lpad(v_no::text, 6, '0');

  insert into public.sales(invoice_no, fy, customer_id, customer_name, customer_phone, channel, note,
                           place_of_supply, is_igst, gst_scheme, seller)
  values (v_invoice, v_fy, v_cust, v_cname, nullif(v_phone, ''), p_channel,
          nullif(trim(coalesce(p_note, '')), ''), v_pos, v_inter, s.gst_scheme,
          jsonb_build_object('name', s.shop_name, 'address', s.address, 'phone', s.phone,
                             'gstin', s.gstin, 'state_code', s.state_code))
  returning id into v_sale_id;

  -- Items: lock each variant row (fixed order), block overselling
  for v_item in
    select value from jsonb_array_elements(p_items) order by value->>'variant_id'
  loop
    v_vid := (v_item->>'variant_id')::uuid;
    v_qty := (v_item->>'qty')::integer;
    v_disc := coalesce((v_item->>'discount_paise')::bigint, 0);
    if v_qty is null or v_qty < 1 then raise exception 'Quantity must be at least 1'; end if;

    v_rate := case when s.gst_scheme = 'regular' then coalesce((v_item->>'gst_rate')::numeric, 0) else 0 end;
    if s.gst_scheme = 'regular' and not (v_rate = any(s.allowed_gst_rates)) then
      raise exception 'GST rate % is not in the allowed list (see Settings)', v_rate;
    end if;

    select v.id, v.size, v.colour, v.sku, v.barcode, v.mrp_paise, v.selling_price_paise, v.stock, v.reserved,
           p.name as pname, p.hsn_code as hsn
      into r
      from public.variants v join public.products p on p.id = v.product_id
     where v.id = v_vid and v.active
       for update of v;
    if not found then raise exception 'Item not found or no longer active'; end if;
    if r.stock - r.reserved < v_qty then
      raise exception 'Not enough stock for % % % (% available)', r.pname, r.size, r.colour, r.stock - r.reserved;
    end if;

    v_gross := v_qty::bigint * r.selling_price_paise;
    if v_disc < 0 or v_disc > v_gross then
      raise exception 'Discount on % is more than the item amount', r.pname;
    end if;

    v_line := v_line + 1;
    insert into public.sale_items(sale_id, line_no, variant_id, product_name, size, colour, sku, barcode, hsn_code,
                                  qty, mrp_paise, unit_price_paise, line_discount_paise, line_total_paise, gst_rate)
    values (v_sale_id, v_line, r.id, r.pname, r.size, r.colour, r.sku, r.barcode, r.hsn,
            v_qty, r.mrp_paise, r.selling_price_paise, v_disc, v_gross - v_disc, v_rate)
    returning id into v_item_id;

    select coalesce(purchase_cost_paise, 0) into v_cost from public.variant_costs where variant_id = r.id;
    insert into public.sale_item_costs(sale_item_id, unit_cost_paise) values (v_item_id, coalesce(v_cost, 0));

    update public.variants set stock = stock - v_qty where id = r.id;
    insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
    values (r.id, -v_qty, r.stock - v_qty, 'sale', v_invoice);

    v_subtotal := v_subtotal + v_gross;
    v_item_disc := v_item_disc + v_disc;
  end loop;

  -- Bill discount shared across lines in proportion to value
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

  -- GST per line: price includes GST. taxable = total x 100 / (100 + rate); GST = total - taxable
  for r2 in select id, line_total_paise, gst_rate from public.sale_items where sale_id = v_sale_id order by line_no loop
    v_taxable := round(r2.line_total_paise::numeric * 100 / (100 + r2.gst_rate));
    v_gst := r2.line_total_paise - v_taxable;
    if v_inter then
      v_cgst := 0; v_sgst := 0; v_igst := v_gst;
    else
      v_cgst := v_gst / 2; v_sgst := v_gst - v_cgst; v_igst := 0;
    end if;
    update public.sale_items
       set taxable_paise = v_taxable, gst_paise = v_gst, cgst_paise = v_cgst, sgst_paise = v_sgst, igst_paise = v_igst
     where id = r2.id;
    t_taxable := t_taxable + v_taxable; t_cgst := t_cgst + v_cgst; t_sgst := t_sgst + v_sgst; t_igst := t_igst + v_igst;
  end loop;

  -- Shipping charge (price includes GST). Rate follows the setting in Settings.
  if v_ship > 0 then
    if s.gst_scheme = 'regular' then
      v_ship_rate := case s.shipping_gst_mode
        when 'fixed' then s.shipping_gst_rate
        when 'highest' then coalesce((select max(gst_rate) from public.sale_items where sale_id = v_sale_id), 0)
        else 0 end;
    end if;
    v_ship_taxable := round(v_ship::numeric * 100 / (100 + v_ship_rate));
    v_ship_gst := v_ship - v_ship_taxable;
    if v_inter then
      v_ship_igst := v_ship_gst;
    else
      v_ship_cgst := v_ship_gst / 2; v_ship_sgst := v_ship_gst - v_ship_cgst;
    end if;
    t_taxable := t_taxable + v_ship_taxable; t_cgst := t_cgst + v_ship_cgst;
    t_sgst := t_sgst + v_ship_sgst; t_igst := t_igst + v_ship_igst;
    v_total := v_total + v_ship;
  end if;

  update public.sales
     set shipping_paise = v_ship, shipping_gst_rate = v_ship_rate,
         shipping_taxable_paise = v_ship_taxable, shipping_gst_paise = v_ship_gst,
         subtotal_paise = v_subtotal, item_discount_paise = v_item_disc,
         bill_discount_paise = v_bill_disc, total_paise = v_total,
         taxable_total_paise = t_taxable, cgst_total_paise = t_cgst, sgst_total_paise = t_sgst, igst_total_paise = t_igst
   where id = v_sale_id;

  -- Credit note (store credit from a return or exchange) used as part payment
  if p_credit_note_id is not null then
    select * into cn from public.credit_notes where id = p_credit_note_id for update;
    if not found then raise exception 'Credit note not found'; end if;
    v_cn_bal := cn.total_paise - cn.applied_paise - cn.refunded_paise;
    if v_cn_bal <= 0 then raise exception 'Credit note % has no balance left', cn.cn_no; end if;
    v_cn_apply := least(v_cn_bal, v_total);
    insert into public.payments(sale_id, mode, amount_paise, reference)
    values (v_sale_id, 'credit_note', v_cn_apply, cn.cn_no);
    update public.credit_notes set applied_paise = applied_paise + v_cn_apply where id = cn.id;
    v_paid := v_paid + v_cn_apply;
  end if;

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
    if v_mode = 'credit' then
      insert into public.ledger_entries(customer_id, kind, amount_paise, sale_id, note)
      values (v_cust, 'sale_credit', v_amt, v_sale_id, v_invoice);
    end if;
  end loop;
  if p_pay_rest_mode is not null and v_paid < v_total then
    v_amt := v_total - v_paid;
    if p_pay_rest_mode = 'credit' and v_cust is null then raise exception 'Customer phone is required for credit sales'; end if;
    insert into public.payments(sale_id, mode, amount_paise, reference)
    values (v_sale_id, p_pay_rest_mode, v_amt, case when p_order_id is not null then 'Online order' end);
    if p_pay_rest_mode = 'credit' then
      insert into public.ledger_entries(customer_id, kind, amount_paise, sale_id, note)
      values (v_cust, 'sale_credit', v_amt, v_sale_id, v_invoice);
    end if;
    v_paid := v_total;
  end if;
  if v_paid <> v_total then
    raise exception 'Payments (Rs %) do not match the bill total (Rs %). Refresh the page and try again.',
      to_char(v_paid / 100.0, 'FM9999990.00'), to_char(v_total / 100.0, 'FM9999990.00');
  end if;

  if p_order_id is not null then
    update public.orders set sale_id = v_sale_id where id = p_order_id;
  end if;

  return jsonb_build_object('sale_id', v_sale_id, 'invoice_no', v_invoice, 'total_paise', v_total);
end $$;

revoke execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text, uuid, integer, text, uuid) from public, anon;
grant execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text, uuid, integer, text, uuid) to authenticated;

create or replace function public.cancel_sale(p_sale_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare s record; r record; pr record; v_stock integer; v_credit bigint;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Please give a reason'; end if;
  select id, invoice_no, status, customer_id into s from public.sales where id = p_sale_id for update;
  if not found then raise exception 'Bill not found'; end if;
  if s.status = 'cancelled' then raise exception 'This bill is already cancelled'; end if;
  if exists (select 1 from public.credit_notes where sale_id = p_sale_id) then
    raise exception 'This bill already has credit notes, so it cannot be cancelled';
  end if;
  for r in select variant_id, qty from public.sale_items where sale_id = p_sale_id order by variant_id loop
    update public.variants set stock = stock + r.qty where id = r.variant_id returning stock into v_stock;
    insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
    values (r.variant_id, r.qty, v_stock, 'return', 'Cancelled ' || s.invoice_no);
  end loop;
  for pr in select amount_paise, reference from public.payments where sale_id = p_sale_id and mode = 'credit_note' loop
    update public.credit_notes set applied_paise = applied_paise - pr.amount_paise where cn_no = pr.reference;
  end loop;
  select coalesce(sum(amount_paise), 0) into v_credit from public.payments where sale_id = p_sale_id and mode = 'credit';
  if v_credit > 0 and s.customer_id is not null then
    insert into public.ledger_entries(customer_id, kind, amount_paise, sale_id, note)
    values (s.customer_id, 'cancel_adjust', -v_credit, p_sale_id, 'Cancelled ' || s.invoice_no);
  end if;
  update public.orders set status = 'cancelled', cancel_reason = 'Bill cancelled: ' || trim(p_reason) where sale_id = p_sale_id and status <> 'cancelled';
  update public.sales set status = 'cancelled', cancelled_at = now(), cancel_reason = trim(p_reason) where id = p_sale_id;
end $$;

revoke execute on function public.adjust_stock(uuid, integer, text, text) from public, anon;
revoke execute on function public.create_order(text, text, text, text, text, text, text, text, integer, text, text, jsonb) from public, anon;
revoke execute on function public.update_order(uuid, text, text, text) from public, anon;
revoke execute on function public.cancel_order(uuid, text) from public, anon;
revoke execute on function public.mark_cod_received(uuid, text) from public, anon;
revoke execute on function public.cancel_sale(uuid, text) from public, anon;
grant execute on function public.adjust_stock(uuid, integer, text, text) to authenticated;
grant execute on function public.create_order(text, text, text, text, text, text, text, text, integer, text, text, jsonb) to authenticated;
grant execute on function public.update_order(uuid, text, text, text) to authenticated;
grant execute on function public.cancel_order(uuid, text) to authenticated;
grant execute on function public.mark_cod_received(uuid, text) to authenticated;
grant execute on function public.cancel_sale(uuid, text) to authenticated;
