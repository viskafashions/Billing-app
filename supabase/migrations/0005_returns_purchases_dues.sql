-- Step 5: returns and exchanges (credit notes), suppliers and purchases, customer dues ledger.
-- Money in integer paise. Credit notes are numbered like C2627-000001 and never edited or deleted.

-- ---------- Credit notes ----------
create table if not exists public.cn_counters (
  fy text primary key,
  last_no integer not null default 0
);
alter table public.cn_counters enable row level security;  -- no policies: only functions use it

create table if not exists public.credit_notes (
  id uuid primary key default gen_random_uuid(),
  cn_no text not null unique check (char_length(cn_no) <= 16),
  fy text not null,
  note_date timestamptz not null default now(),
  sale_id uuid not null references public.sales(id),
  customer_id uuid references public.customers(id),
  customer_name text,
  customer_phone text,
  reason text not null,
  refund_mode text not null check (refund_mode in ('cash','upi','card','adjust_dues','store_credit')),
  settle_mode text check (settle_mode in ('cash','upi','card')),
  total_paise integer not null default 0,
  taxable_total_paise integer not null default 0,
  cgst_total_paise integer not null default 0,
  sgst_total_paise integer not null default 0,
  igst_total_paise integer not null default 0,
  is_igst boolean not null default false,
  gst_scheme text not null default 'regular',
  place_of_supply text,
  seller jsonb,
  applied_paise integer not null default 0 check (applied_paise >= 0),   -- used as payment on later bills
  refunded_paise integer not null default 0 check (refunded_paise >= 0), -- paid back / adjusted
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check (applied_paise + refunded_paise <= total_paise)
);
create index if not exists credit_notes_sale_idx on public.credit_notes(sale_id);

create table if not exists public.credit_note_items (
  id uuid primary key default gen_random_uuid(),
  credit_note_id uuid not null references public.credit_notes(id),
  sale_item_id uuid not null references public.sale_items(id),
  variant_id uuid not null references public.variants(id),
  product_name text not null,
  size text not null default '',
  colour text not null default '',
  hsn_code text,
  qty integer not null check (qty > 0),
  restocked boolean not null default true,
  gst_rate numeric(5,2) not null default 0,
  line_total_paise integer not null,
  taxable_paise integer not null default 0,
  gst_paise integer not null default 0,
  cgst_paise integer not null default 0,
  sgst_paise integer not null default 0,
  igst_paise integer not null default 0
);
create index if not exists credit_note_items_cn_idx on public.credit_note_items(credit_note_id);
create index if not exists credit_note_items_si_idx on public.credit_note_items(sale_item_id);

-- Credit notes can be used as a payment on a later bill
alter table public.payments drop constraint if exists payments_mode_check;
alter table public.payments add constraint payments_mode_check
  check (mode in ('cash','upi','card','credit','credit_note'));

-- ---------- Customer dues ledger ----------
-- Positive = customer owes more. Negative = customer paid or was credited.
create table if not exists public.ledger_entries (
  id bigint generated always as identity primary key,
  customer_id uuid not null references public.customers(id),
  entry_date timestamptz not null default now(),
  kind text not null check (kind in ('sale_credit','payment','return_adjust','cancel_adjust')),
  amount_paise integer not null check (amount_paise <> 0),
  mode text,
  sale_id uuid references public.sales(id),
  credit_note_id uuid references public.credit_notes(id),
  note text,
  created_by uuid default auth.uid()
);
create index if not exists ledger_customer_idx on public.ledger_entries(customer_id, entry_date);

-- Credit sales made in Steps 3 and 4 had no ledger entry: add them once
insert into public.ledger_entries(customer_id, kind, amount_paise, sale_id, note, entry_date)
select s.customer_id, 'sale_credit', p.amount_paise, s.id, s.invoice_no, s.sale_date
  from public.payments p join public.sales s on s.id = p.sale_id
 where p.mode = 'credit' and s.status = 'completed' and s.customer_id is not null
   and not exists (select 1 from public.ledger_entries l where l.sale_id = s.id and l.kind = 'sale_credit');

create or replace view public.customer_balances with (security_invoker = true) as
select c.id, c.phone, c.name, coalesce(sum(l.amount_paise), 0)::integer as balance_paise
  from public.customers c left join public.ledger_entries l on l.customer_id = c.id
 group by c.id, c.phone, c.name;

-- ---------- Suppliers and purchases (owner only: they show purchase cost) ----------
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  gstin text,
  address text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  supplier_id uuid not null references public.suppliers(id),
  bill_no text,
  bill_date date not null default current_date,
  total_paise integer not null default 0,
  paid_paise integer not null default 0 check (paid_paise >= 0),
  payment_mode text check (payment_mode in ('cash','upi','card','bank')),
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check (paid_paise <= total_paise)
);
create unique index if not exists purchases_supplier_bill_uq
  on public.purchases (supplier_id, lower(bill_no)) where bill_no is not null and bill_no <> '';

create table if not exists public.purchase_items (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null references public.purchases(id),
  variant_id uuid not null references public.variants(id),
  qty integer not null check (qty > 0),
  unit_cost_paise integer not null check (unit_cost_paise >= 0),
  line_total_paise integer not null
);
create index if not exists purchase_items_purchase_idx on public.purchase_items(purchase_id);

-- ---------- Row Level Security ----------
alter table public.credit_notes enable row level security;
alter table public.credit_note_items enable row level security;
alter table public.ledger_entries enable row level security;
alter table public.suppliers enable row level security;
alter table public.purchases enable row level security;
alter table public.purchase_items enable row level security;

drop policy if exists "read credit notes" on public.credit_notes;
create policy "read credit notes" on public.credit_notes for select to authenticated using (true);
drop policy if exists "read credit note items" on public.credit_note_items;
create policy "read credit note items" on public.credit_note_items for select to authenticated using (true);
drop policy if exists "read ledger" on public.ledger_entries;
create policy "read ledger" on public.ledger_entries for select to authenticated using (true);

drop policy if exists "owner reads suppliers" on public.suppliers;
create policy "owner reads suppliers" on public.suppliers for select to authenticated using (public.is_owner());
drop policy if exists "owner adds suppliers" on public.suppliers;
create policy "owner adds suppliers" on public.suppliers for insert to authenticated with check (public.is_owner());
drop policy if exists "owner edits suppliers" on public.suppliers;
create policy "owner edits suppliers" on public.suppliers for update to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists "owner reads purchases" on public.purchases;
create policy "owner reads purchases" on public.purchases for select to authenticated using (public.is_owner());
drop policy if exists "owner reads purchase items" on public.purchase_items;
create policy "owner reads purchase items" on public.purchase_items for select to authenticated using (public.is_owner());
-- No other write policies: credit notes, ledger and purchases are written only by the functions below.

grant select on public.credit_notes, public.credit_note_items, public.ledger_entries,
                public.customer_balances, public.purchases, public.purchase_items to authenticated;
grant select, insert, update on public.suppliers to authenticated;
revoke all on public.credit_notes, public.credit_note_items, public.ledger_entries, public.customer_balances,
              public.suppliers, public.purchases, public.purchase_items, public.cn_counters from anon;

-- ---------- Bill with credit-note payment and dues ledger (replaces the Step 4 version) ----------
drop function if exists public.create_sale(jsonb, jsonb, integer, text, text, text, text, text);

create or replace function public.create_sale(
  p_items jsonb, p_payments jsonb, p_bill_discount_paise integer,
  p_customer_phone text, p_customer_name text, p_channel text, p_note text,
  p_place_of_supply text default null,
  p_credit_note_id uuid default null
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
  if v_paid <> v_total then
    raise exception 'Payments (Rs %) do not match the bill total (Rs %). Refresh the page and try again.',
      to_char(v_paid / 100.0, 'FM9999990.00'), to_char(v_total / 100.0, 'FM9999990.00');
  end if;

  return jsonb_build_object('sale_id', v_sale_id, 'invoice_no', v_invoice, 'total_paise', v_total);
end $$;

revoke execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text, uuid) from public, anon;
grant execute on function public.create_sale(jsonb, jsonb, integer, text, text, text, text, text, uuid) to authenticated;

-- ---------- Return or exchange: makes a credit note, puts stock back ----------
-- p_items: [{ "sale_item_id": "...", "qty": 1, "restock": true }]
-- p_refund_mode: cash | upi | card | adjust_dues (reduce what the customer owes) | store_credit (use on a new bill)
create or replace function public.create_return(p_sale_id uuid, p_items jsonb, p_reason text, p_refund_mode text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  sale record; si record;
  v_now timestamp; v_start integer; v_fy text; v_no integer; v_cn_no text; v_cn_id uuid;
  v_item jsonb; v_qty integer; v_restock boolean;
  v_ret_qty bigint; v_ret_val bigint; v_left integer; v_refund bigint;
  v_taxable bigint; v_gst bigint; v_cgst bigint; v_sgst bigint; v_igst bigint;
  t_total bigint := 0; t_taxable bigint := 0; t_cgst bigint := 0; t_sgst bigint := 0; t_igst bigint := 0;
  v_stock integer; v_balance bigint; v_refunded bigint := 0;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'Please give a reason'; end if;
  if p_refund_mode is null or p_refund_mode not in ('cash','upi','card','adjust_dues','store_credit') then
    raise exception 'Invalid refund method';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Choose at least one item to return';
  end if;
  if (select count(distinct value->>'sale_item_id') from jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) then
    raise exception 'The same item appears twice';
  end if;

  -- Lock the bill so two returns of the same bill cannot overlap
  select * into sale from public.sales where id = p_sale_id for update;
  if not found then raise exception 'Bill not found'; end if;
  if sale.status <> 'completed' then raise exception 'Only completed bills can be returned'; end if;
  if p_refund_mode = 'adjust_dues' and sale.customer_id is null then
    raise exception 'This bill has no customer, so it cannot be adjusted against dues';
  end if;

  v_now := now() at time zone 'Asia/Kolkata';
  v_start := case when extract(month from v_now) >= 4 then extract(year from v_now)::integer
                  else extract(year from v_now)::integer - 1 end;
  v_fy := lpad((v_start % 100)::text, 2, '0') || lpad(((v_start + 1) % 100)::text, 2, '0');
  insert into public.cn_counters(fy, last_no) values (v_fy, 1)
  on conflict (fy) do update set last_no = public.cn_counters.last_no + 1
  returning last_no into v_no;
  v_cn_no := 'C' || v_fy || '-' || lpad(v_no::text, 6, '0');

  insert into public.credit_notes(cn_no, fy, sale_id, customer_id, customer_name, customer_phone, reason,
                                  refund_mode, is_igst, gst_scheme, place_of_supply, seller)
  values (v_cn_no, v_fy, sale.id, sale.customer_id, sale.customer_name, sale.customer_phone, trim(p_reason),
          p_refund_mode, sale.is_igst, sale.gst_scheme, sale.place_of_supply, sale.seller)
  returning id into v_cn_id;

  for v_item in
    select value from jsonb_array_elements(p_items)
     order by (select x.variant_id from public.sale_items x where x.id = (value->>'sale_item_id')::uuid)
  loop
    v_qty := (v_item->>'qty')::integer;
    v_restock := coalesce((v_item->>'restock')::boolean, true);
    select * into si from public.sale_items
     where id = (v_item->>'sale_item_id')::uuid and sale_id = p_sale_id;
    if not found then raise exception 'An item does not belong to this bill'; end if;
    if v_qty is null or v_qty < 1 then raise exception 'Return quantity must be at least 1'; end if;

    select coalesce(sum(ci.qty), 0), coalesce(sum(ci.line_total_paise), 0)
      into v_ret_qty, v_ret_val
      from public.credit_note_items ci where ci.sale_item_id = si.id;
    v_left := si.qty - v_ret_qty;
    if v_qty > v_left then
      raise exception 'Cannot return % of % % (only % left to return)', v_qty, si.product_name, si.size, v_left;
    end if;

    if v_qty = v_left then
      v_refund := si.line_total_paise - v_ret_val;
    else
      v_refund := round(si.line_total_paise::numeric * v_qty / si.qty);
    end if;

    v_taxable := round(v_refund::numeric * 100 / (100 + si.gst_rate));
    v_gst := v_refund - v_taxable;
    if sale.is_igst then
      v_cgst := 0; v_sgst := 0; v_igst := v_gst;
    else
      v_cgst := v_gst / 2; v_sgst := v_gst - v_cgst; v_igst := 0;
    end if;

    insert into public.credit_note_items(credit_note_id, sale_item_id, variant_id, product_name, size, colour, hsn_code,
                                         qty, restocked, gst_rate, line_total_paise, taxable_paise, gst_paise,
                                         cgst_paise, sgst_paise, igst_paise)
    values (v_cn_id, si.id, si.variant_id, si.product_name, si.size, si.colour, si.hsn_code,
            v_qty, v_restock, si.gst_rate, v_refund, v_taxable, v_gst, v_cgst, v_sgst, v_igst);

    if v_restock then
      update public.variants set stock = stock + v_qty where id = si.variant_id returning stock into v_stock;
      insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
      values (si.variant_id, v_qty, v_stock, 'return', v_cn_no);
    end if;

    t_total := t_total + v_refund; t_taxable := t_taxable + v_taxable;
    t_cgst := t_cgst + v_cgst; t_sgst := t_sgst + v_sgst; t_igst := t_igst + v_igst;
  end loop;

  if t_total <= 0 then raise exception 'Nothing to refund'; end if;

  if p_refund_mode = 'adjust_dues' then
    perform 1 from public.customers where id = sale.customer_id for update;
    select coalesce(sum(amount_paise), 0) into v_balance from public.ledger_entries where customer_id = sale.customer_id;
    if t_total > v_balance then
      raise exception 'Customer owes only Rs %. Refund the rest by cash, UPI or card.',
        to_char(greatest(v_balance, 0) / 100.0, 'FM9999990.00');
    end if;
    insert into public.ledger_entries(customer_id, kind, amount_paise, credit_note_id, sale_id, note)
    values (sale.customer_id, 'return_adjust', -t_total, v_cn_id, sale.id, v_cn_no);
    v_refunded := t_total;
  elsif p_refund_mode in ('cash','upi','card') then
    v_refunded := t_total;
  end if;

  update public.credit_notes
     set total_paise = t_total, taxable_total_paise = t_taxable, cgst_total_paise = t_cgst,
         sgst_total_paise = t_sgst, igst_total_paise = t_igst, refunded_paise = v_refunded
   where id = v_cn_id;

  return jsonb_build_object('credit_note_id', v_cn_id, 'cn_no', v_cn_no, 'total_paise', t_total);
end $$;

-- Pay back the unused balance of a store-credit note
create or replace function public.settle_credit_note(p_cn_id uuid, p_mode text)
returns integer language plpgsql security definer set search_path = public as $$
declare cn record; v_bal integer;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  if p_mode is null or p_mode not in ('cash','upi','card') then raise exception 'Invalid refund method'; end if;
  select * into cn from public.credit_notes where id = p_cn_id for update;
  if not found then raise exception 'Credit note not found'; end if;
  v_bal := cn.total_paise - cn.applied_paise - cn.refunded_paise;
  if v_bal <= 0 then raise exception 'Nothing left to refund on this credit note'; end if;
  update public.credit_notes set refunded_paise = refunded_paise + v_bal, settle_mode = p_mode where id = p_cn_id;
  return v_bal;
end $$;

-- Customer pays back some of what they owe
create or replace function public.record_customer_payment(p_customer_id uuid, p_amount_paise integer, p_mode text, p_note text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_balance bigint;
begin
  if auth.uid() is null or not exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'Not allowed';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then raise exception 'Enter an amount above zero'; end if;
  if p_mode is null or p_mode not in ('cash','upi','card') then raise exception 'Invalid payment mode'; end if;
  perform 1 from public.customers where id = p_customer_id for update;
  if not found then raise exception 'Customer not found'; end if;
  select coalesce(sum(amount_paise), 0) into v_balance from public.ledger_entries where customer_id = p_customer_id;
  if p_amount_paise > v_balance then
    raise exception 'Customer owes only Rs %', to_char(greatest(v_balance, 0) / 100.0, 'FM9999990.00');
  end if;
  insert into public.ledger_entries(customer_id, kind, amount_paise, mode, note)
  values (p_customer_id, 'payment', -p_amount_paise, p_mode, nullif(trim(coalesce(p_note, '')), ''));
  return (v_balance - p_amount_paise)::integer;
end $$;

-- Cancel a bill (owner only). Now also undoes dues and credit-note use; blocked if the bill has returns.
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
  update public.sales set status = 'cancelled', cancelled_at = now(), cancel_reason = trim(p_reason) where id = p_sale_id;
end $$;

-- ---------- Purchase entry (owner only): increases stock, logs it, can update purchase cost ----------
-- p_items: [{ "variant_id": "...", "qty": 10, "unit_cost_paise": 80000 }]
create or replace function public.create_purchase(
  p_supplier_id uuid, p_bill_no text, p_bill_date date, p_items jsonb,
  p_paid_paise integer, p_payment_mode text, p_note text, p_update_cost boolean
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_pid uuid; v_item jsonb; v_vid uuid; v_qty integer; v_cost integer; v_stock integer;
  v_total bigint := 0; v_paid bigint := coalesce(p_paid_paise, 0);
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if not exists (select 1 from public.suppliers where id = p_supplier_id and active) then
    raise exception 'Choose a supplier';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one item';
  end if;
  if (select count(distinct value->>'variant_id') from jsonb_array_elements(p_items)) <> jsonb_array_length(p_items) then
    raise exception 'The same item appears twice';
  end if;
  if v_paid < 0 then raise exception 'Paid amount cannot be negative'; end if;
  if v_paid > 0 and (p_payment_mode is null or p_payment_mode not in ('cash','upi','card','bank')) then
    raise exception 'Choose how you paid the supplier';
  end if;

  insert into public.purchases(supplier_id, bill_no, bill_date, payment_mode, note)
  values (p_supplier_id, nullif(trim(coalesce(p_bill_no, '')), ''), coalesce(p_bill_date, current_date),
          case when v_paid > 0 then p_payment_mode else null end, nullif(trim(coalesce(p_note, '')), ''))
  returning id into v_pid;

  for v_item in select value from jsonb_array_elements(p_items) order by value->>'variant_id' loop
    v_vid := (v_item->>'variant_id')::uuid;
    v_qty := (v_item->>'qty')::integer;
    v_cost := (v_item->>'unit_cost_paise')::integer;
    if v_qty is null or v_qty < 1 then raise exception 'Quantity must be at least 1'; end if;
    if v_cost is null or v_cost < 0 then raise exception 'Cost cannot be negative'; end if;

    update public.variants set stock = stock + v_qty where id = v_vid returning stock into v_stock;
    if not found then raise exception 'Item not found'; end if;
    insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
    values (v_vid, v_qty, v_stock, 'purchase', 'Purchase ' || coalesce(nullif(trim(coalesce(p_bill_no, '')), ''), '(no bill no.)'));
    insert into public.purchase_items(purchase_id, variant_id, qty, unit_cost_paise, line_total_paise)
    values (v_pid, v_vid, v_qty, v_cost, v_qty::bigint * v_cost);
    if coalesce(p_update_cost, false) then
      insert into public.variant_costs(variant_id, purchase_cost_paise) values (v_vid, v_cost)
      on conflict (variant_id) do update set purchase_cost_paise = excluded.purchase_cost_paise;
    end if;
    v_total := v_total + v_qty::bigint * v_cost;
  end loop;

  if v_paid > v_total then raise exception 'Paid amount is more than the purchase total'; end if;
  update public.purchases set total_paise = v_total, paid_paise = v_paid where id = v_pid;
  return v_pid;
exception when unique_violation then
  raise exception 'This supplier bill number has already been entered';
end $$;

revoke execute on function public.create_return(uuid, jsonb, text, text) from public, anon;
revoke execute on function public.settle_credit_note(uuid, text) from public, anon;
revoke execute on function public.record_customer_payment(uuid, integer, text, text) from public, anon;
revoke execute on function public.cancel_sale(uuid, text) from public, anon;
revoke execute on function public.create_purchase(uuid, text, date, jsonb, integer, text, text, boolean) from public, anon;
grant execute on function public.create_return(uuid, jsonb, text, text) to authenticated;
grant execute on function public.settle_credit_note(uuid, text) to authenticated;
grant execute on function public.record_customer_payment(uuid, integer, text, text) to authenticated;
grant execute on function public.cancel_sale(uuid, text) to authenticated;
grant execute on function public.create_purchase(uuid, text, date, jsonb, integer, text, text, boolean) to authenticated;
