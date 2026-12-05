-- 0016: an "Other item" for small things sold without a SKU (fabric, buttons, laces...). Safe to run again.
-- Built-in code ITEM-OTHER. Like "Other service" it keeps no stock; the name and price are typed on the bill.
-- Run AFTER 0014 and 0015. Replaces save_service and create_sale.

do $do$
declare v_pid uuid;
begin
  if not exists (select 1 from public.variants where sku = 'ITEM-OTHER') then
    insert into public.products(name, category, hsn_code, gst_rate) values ('Other item (no SKU)', 'Misc', null, 5) returning id into v_pid;
    insert into public.variants(product_id, size, colour, sku, barcode, mrp_paise, selling_price_paise, stock, low_stock_level, active, is_service)
    values (v_pid, '', '', 'ITEM-OTHER', 'ITEM-OTHER', 100, 100, 0, 0, true, true);
  end if;
end $do$;

create or replace function public.save_service(
  p_id uuid, p_name text, p_price_paise integer, p_cost_paise integer, p_gst_rate numeric, p_sac text, p_active boolean default true
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_pid uuid; v_vid uuid; v_n integer; v_sku text;
  v_name text := nullif(trim(coalesce(p_name, '')), '');
  s record; v_cursku text;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if v_name is null then raise exception 'Give the service a name'; end if;
  if p_price_paise is null or p_price_paise <= 0 or p_price_paise > 100000000 then raise exception 'The price must be more than zero'; end if;
  if coalesce(p_cost_paise, 0) < 0 then raise exception 'The cost cannot be negative'; end if;
  select gst_scheme, allowed_gst_rates into s from public.shop_settings where id = 1;
  if found and s.gst_scheme = 'regular' and (p_gst_rate is null or not (p_gst_rate = any(s.allowed_gst_rates))) then
    raise exception 'GST rate % is not in the allowed list (see Settings)', p_gst_rate;
  end if;
  if exists (
    select 1 from public.variants v join public.products p on p.id = v.product_id
     where v.is_service and lower(p.name) = lower(v_name) and v.id is distinct from p_id
  ) then raise exception 'A service called "%" already exists', v_name; end if;

  if p_id is null then
    select coalesce(max(substring(sku from 4)::integer), 0) + 1 into v_n from public.variants where sku ~ '^SRV[0-9]+$';
    v_sku := 'SRV' || lpad(v_n::text, 4, '0');
    insert into public.products(name, category, hsn_code, gst_rate)
    values (v_name, 'Service', nullif(trim(coalesce(p_sac, '')), ''), p_gst_rate) returning id into v_pid;
    insert into public.variants(product_id, size, colour, sku, barcode, mrp_paise, selling_price_paise, stock, low_stock_level, active, is_service)
    values (v_pid, '', '', v_sku, v_sku, p_price_paise, p_price_paise, 0, 0, coalesce(p_active, true), true)
    returning id into v_vid;
  else
    select product_id, sku into v_pid, v_cursku from public.variants where id = p_id and is_service for update;
    if not found then raise exception 'Service not found'; end if;
    if v_cursku in ('SRV-OTHER', 'ITEM-OTHER') then -- the built-in "Other" lines: only the GST rate, SAC code and visibility can change
      select name into v_name from public.products where id = v_pid;
      select selling_price_paise into p_price_paise from public.variants where id = p_id;
    end if;
    update public.products set name = v_name, hsn_code = nullif(trim(coalesce(p_sac, '')), ''), gst_rate = p_gst_rate where id = v_pid;
    update public.variants set mrp_paise = p_price_paise, selling_price_paise = p_price_paise, active = coalesce(p_active, true) where id = p_id;
    v_vid := p_id;
  end if;

  insert into public.variant_costs(variant_id, purchase_cost_paise) values (v_vid, coalesce(p_cost_paise, 0))
  on conflict (variant_id) do update set purchase_cost_paise = excluded.purchase_cost_paise;
  return v_vid;
end $$;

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
  v_price bigint; v_ovr bigint; v_is_owner boolean := public.is_owner(); v_pname text; v_desc text;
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
  if (select count(distinct (value->>'variant_id') || '|' || coalesce(value->>'description', '')) from jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) then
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

    select v.id, v.size, v.colour, v.sku, v.barcode, v.mrp_paise, v.selling_price_paise, v.stock, v.reserved, v.is_service,
           p.name as pname, p.hsn_code as hsn
      into r
      from public.variants v join public.products p on p.id = v.product_id
     where v.id = v_vid and v.active
       for update of v;
    if not found then raise exception 'Item not found or no longer active'; end if;
    if not r.is_service and r.stock - r.reserved < v_qty then
      raise exception 'Not enough stock for % % % (% available)', r.pname, r.size, r.colour, r.stock - r.reserved;
    end if;

    -- Price on the bill: the list price, unless a different price was typed. Services: anyone may change it. Products: owner only.
    v_price := r.selling_price_paise;
    v_ovr := nullif(v_item->>'unit_price_paise', '')::bigint;
    if v_ovr is not null and v_ovr <> v_price then
      if not (r.is_service or v_is_owner) then
        raise exception 'Only the owner can change the price of %. Use a discount instead.', r.pname;
      end if;
      if v_ovr <= 0 or v_ovr > 100000000 then
        raise exception 'The price of % must be more than zero', r.pname;
      end if;
      v_price := v_ovr;
    end if;

    -- The built-in "Other service" and "Other item": the name is typed on the bill and the price must be typed too
    v_pname := r.pname;
    if r.sku in ('SRV-OTHER', 'ITEM-OTHER') then
      v_desc := nullif(trim(coalesce(v_item->>'description', '')), '');
      if v_desc is null then raise exception 'Type what the Other line is'; end if;
      if v_ovr is null then raise exception 'Enter the price of the Other line'; end if;
      v_pname := left(v_desc, 80);
    end if;

    v_gross := v_qty::bigint * v_price;
    if v_disc < 0 or v_disc > v_gross then
      raise exception 'Discount on % is more than the item amount', r.pname;
    end if;

    v_line := v_line + 1;
    insert into public.sale_items(sale_id, line_no, variant_id, product_name, size, colour, sku, barcode, hsn_code,
                                  qty, mrp_paise, unit_price_paise, line_discount_paise, line_total_paise, gst_rate)
    values (v_sale_id, v_line, r.id, v_pname, r.size, r.colour, r.sku, r.barcode, r.hsn,
            v_qty, greatest(r.mrp_paise, v_price), v_price, v_disc, v_gross - v_disc, v_rate)
    returning id into v_item_id;

    select coalesce(purchase_cost_paise, 0) into v_cost from public.variant_costs where variant_id = r.id;
    insert into public.sale_item_costs(sale_item_id, unit_cost_paise) values (v_item_id, coalesce(v_cost, 0));

    if not r.is_service then
      update public.variants set stock = stock - v_qty where id = r.id;
      insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
      values (r.id, -v_qty, r.stock - v_qty, 'sale', v_invoice);
    end if;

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

revoke all on function public.save_service(uuid, text, integer, integer, numeric, text, boolean) from public, anon;
grant execute on function public.save_service(uuid, text, integer, integer, numeric, text, boolean) to authenticated;
revoke execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text, uuid, integer, text, uuid) from public, anon;
grant execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text, uuid, integer, text, uuid) to authenticated;
