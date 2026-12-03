-- Step 4: GST. Prices include GST. Rates live in tables with effective dates, not in code.

-- 1. Shop settings (one row)
create table if not exists public.shop_settings (
  id integer primary key default 1 check (id = 1),
  shop_name text not null default 'My Shop',
  address text,
  phone text,
  state_code text not null default '29' check (state_code ~ '^[0-9]{2}$'),   -- 29 = Karnataka
  gstin text,
  gst_scheme text not null default 'regular' check (gst_scheme in ('regular','composition')),
  upi_id text,
  footer_text text default 'Thank you! Visit again.',
  allowed_gst_rates numeric[] not null default '{0,5,18,40}'
);
insert into public.shop_settings (id) values (1) on conflict (id) do nothing;

-- 2. Garment slab rules with effective dates (history is kept; add a new row when the law changes)
create table if not exists public.gst_slab_rules (
  id bigint generated always as identity primary key,
  effective_from date not null unique,
  threshold_paise integer not null check (threshold_paise > 0),  -- taxable value per piece
  low_rate numeric(5,2) not null,
  high_rate numeric(5,2) not null,
  note text
);
insert into public.gst_slab_rules (effective_from, threshold_paise, low_rate, high_rate, note) values
  ('2000-01-01', 100000, 5, 12, 'Before 22 Sep 2025: 5% up to Rs 1,000 per piece, 12% above'),
  ('2025-09-22', 250000, 5, 18, 'From 22 Sep 2025: 5% up to Rs 2,500 per piece, 18% above')
on conflict (effective_from) do nothing;

alter table public.shop_settings enable row level security;
alter table public.gst_slab_rules enable row level security;

drop policy if exists "read settings" on public.shop_settings;
create policy "read settings" on public.shop_settings for select to authenticated using (true);
drop policy if exists "owner updates settings" on public.shop_settings;
create policy "owner updates settings" on public.shop_settings for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

drop policy if exists "read slab rules" on public.gst_slab_rules;
create policy "read slab rules" on public.gst_slab_rules for select to authenticated using (true);
drop policy if exists "owner adds slab rules" on public.gst_slab_rules;
create policy "owner adds slab rules" on public.gst_slab_rules for insert to authenticated
  with check (public.is_owner());

grant select, update on public.shop_settings to authenticated;
grant select, insert on public.gst_slab_rules to authenticated;
revoke all on public.shop_settings, public.gst_slab_rules from anon;

-- 3. Product GST rate (empty = automatic garment slab)
alter table public.products add column if not exists gst_rate numeric(5,2)
  check (gst_rate is null or (gst_rate >= 0 and gst_rate <= 100));

-- 4. GST columns on bills
alter table public.sales
  add column if not exists place_of_supply text,
  add column if not exists is_igst boolean not null default false,
  add column if not exists gst_scheme text not null default 'regular',
  add column if not exists taxable_total_paise integer not null default 0,
  add column if not exists cgst_total_paise integer not null default 0,
  add column if not exists sgst_total_paise integer not null default 0,
  add column if not exists igst_total_paise integer not null default 0,
  add column if not exists seller jsonb;

alter table public.sale_items
  add column if not exists gst_rate numeric(5,2) not null default 0,
  add column if not exists taxable_paise integer not null default 0,
  add column if not exists gst_paise integer not null default 0,
  add column if not exists cgst_paise integer not null default 0,
  add column if not exists sgst_paise integer not null default 0,
  add column if not exists igst_paise integer not null default 0;

-- Bills made in Step 3 (test bills) had no GST: show them as 0% so the totals still add up
update public.sale_items set taxable_paise = line_total_paise where taxable_paise = 0 and gst_paise = 0;
update public.sales set taxable_total_paise = total_paise where taxable_total_paise = 0 and total_paise > 0;

-- 5. New create_sale: same as Step 3 plus a GST rate per line and place of supply
drop function if exists public.create_sale(jsonb, jsonb, integer, text, text, text, text);

create or replace function public.create_sale(
  p_items jsonb, p_payments jsonb, p_bill_discount_paise integer,
  p_customer_phone text, p_customer_name text, p_channel text, p_note text,
  p_place_of_supply text default null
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

  update public.sales
     set subtotal_paise = v_subtotal, item_discount_paise = v_item_disc,
         bill_discount_paise = v_bill_disc, total_paise = v_total,
         taxable_total_paise = t_taxable, cgst_total_paise = t_cgst, sgst_total_paise = t_sgst, igst_total_paise = t_igst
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

revoke execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text) from public, anon;
grant execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text) to authenticated;
