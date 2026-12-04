-- Step 9: Shopify connection.
--   Orders placed on Shopify arrive as Online orders (stock is reserved). Stock changes in the shop are queued
--   and pushed to Shopify by a small server function. Safe to run more than once.
-- Secrets (Shopify client id/secret) are NOT stored here: they live in Supabase Edge Function secrets.

-- ---------- Orders: link to the Shopify order ----------
alter table public.orders
  add column if not exists shopify_order_id text,
  add column if not exists shopify_order_name text,
  add column if not exists external_total_paise integer,      -- what the customer paid / must pay on Shopify
  add column if not exists external_discount_paise integer;   -- discount given on Shopify
create unique index if not exists orders_shopify_uq on public.orders(shopify_order_id) where shopify_order_id is not null;

-- ---------- Connection state (one row) ----------
create table if not exists public.shopify_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default false,          -- stock is pushed to Shopify only while this is true
  location_id text,                                -- Shopify location whose stock we control
  last_webhook_at timestamptz,
  last_match_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  match_report jsonb
);
insert into public.shopify_settings (id) values (1) on conflict (id) do nothing;

-- our variant <-> Shopify variant / inventory item (matched by SKU)
create table if not exists public.shopify_variant_map (
  variant_id uuid primary key references public.variants(id),
  shopify_variant_id text not null,
  inventory_item_id text not null,
  tracked boolean not null default true,
  last_pushed_qty integer,
  last_pushed_at timestamptz
);

-- every webhook we received, and what happened to it
create table if not exists public.shopify_events (
  webhook_id text primary key,
  topic text not null,
  shopify_order_id text,
  shopify_order_name text,
  status text not null check (status in ('ok', 'error', 'ignored', 'attention')),
  message text,
  payload jsonb,
  order_id uuid references public.orders(id),
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists shopify_events_status_idx on public.shopify_events(status, received_at desc);

-- variants whose stock changed and must be pushed to Shopify
create table if not exists public.shopify_stock_queue (
  variant_id uuid primary key references public.variants(id) on delete cascade,
  queued_at timestamptz not null default now(),
  attempts integer not null default 0,
  last_error text
);

alter table public.shopify_settings enable row level security;
alter table public.shopify_variant_map enable row level security;
alter table public.shopify_events enable row level security;
alter table public.shopify_stock_queue enable row level security;

drop policy if exists "owner reads shopify settings" on public.shopify_settings;
create policy "owner reads shopify settings" on public.shopify_settings for select to authenticated using (public.is_owner());
drop policy if exists "owner updates shopify settings" on public.shopify_settings;
create policy "owner updates shopify settings" on public.shopify_settings for update to authenticated
  using (public.is_owner()) with check (public.is_owner());
drop policy if exists "owner reads shopify map" on public.shopify_variant_map;
create policy "owner reads shopify map" on public.shopify_variant_map for select to authenticated using (public.is_owner());
drop policy if exists "owner reads shopify events" on public.shopify_events;
create policy "owner reads shopify events" on public.shopify_events for select to authenticated using (public.is_owner());
drop policy if exists "owner reads shopify queue" on public.shopify_stock_queue;
create policy "owner reads shopify queue" on public.shopify_stock_queue for select to authenticated using (public.is_owner());

grant select on public.shopify_settings, public.shopify_variant_map, public.shopify_events, public.shopify_stock_queue to authenticated;
grant update on public.shopify_settings to authenticated;

-- ---------- Event log helper (used inside the functions below only) ----------
create or replace function public.shopify_log(
  p_webhook_id text, p_topic text, p_sid text, p_sname text, p_status text, p_msg text, p_payload jsonb, p_order_id uuid
) returns void language sql security definer set search_path = public as $$
  insert into public.shopify_events(webhook_id, topic, shopify_order_id, shopify_order_name, status, message, payload, order_id)
  values (p_webhook_id, p_topic, p_sid, p_sname, p_status, p_msg, p_payload, p_order_id)
  on conflict (webhook_id) do update
     set status = excluded.status, message = excluded.message,
         payload = coalesce(excluded.payload, public.shopify_events.payload),
         order_id = coalesce(excluded.order_id, public.shopify_events.order_id),
         updated_at = now();
$$;
revoke execute on function public.shopify_log(text, text, text, text, text, text, jsonb, uuid) from public, anon, authenticated;

-- ---------- Import a Shopify order ----------
-- Called only by the server function (service role). Nothing is changed unless the whole order can be imported:
-- a problem (missing phone, unknown SKU, unknown state...) is logged as an "error" event and can be retried.
create or replace function public.shopify_import_order(
  p_payload jsonb, p_webhook_id text, p_state_code text default null, p_phone_override text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_sid text := p_payload->>'id';
  v_sname text := coalesce(nullif(p_payload->>'name', ''), '#' || coalesce(p_payload->>'id', ''));
  v_payload jsonb := p_payload || jsonb_build_object('_state_code', p_state_code);
  v_err text := '';
  v_phone text; v_name text; v_addr text; v_city text; v_pin text;
  v_gateways text; v_cod boolean; v_fin text;
  v_ship bigint := 0; v_total bigint; v_disc bigint;
  v_cust uuid; v_oid uuid; v_no integer; v_fy text; v_start integer; v_now timestamp; v_order_no text;
  v_note text; v_vid uuid; v_price integer; v_left integer; v_pname text;
  v_missing text := ''; v_oversold text := ''; v_lines integer := 0;
  r record;
begin
  if v_sid is null then raise exception 'The Shopify order has no id'; end if;

  select id into v_oid from public.orders where shopify_order_id = v_sid;
  if found then
    perform public.shopify_log(p_webhook_id, 'orders/create', v_sid, v_sname, 'ignored', 'Already imported earlier', null, v_oid);
    return jsonb_build_object('ok', true, 'duplicate', true, 'order_id', v_oid);
  end if;

  -- ----- checks (no changes are made until all pass) -----
  if coalesce(nullif(p_payload->>'currency', ''), 'INR') <> 'INR' then
    v_err := v_err || 'Currency is ' || (p_payload->>'currency') || ' but only INR is supported. ';
  end if;

  v_phone := regexp_replace(coalesce(
      nullif(p_phone_override, ''), nullif(p_payload #>> '{shipping_address,phone}', ''), nullif(p_payload->>'phone', ''),
      nullif(p_payload #>> '{customer,phone}', ''), nullif(p_payload #>> '{billing_address,phone}', ''), ''), '\D', '', 'g');
  if length(v_phone) > 10 then v_phone := right(v_phone, 10); end if;
  if length(v_phone) <> 10 then v_err := v_err || 'Phone number is missing or not 10 digits. '; end if;

  v_name := nullif(trim(coalesce(
      nullif(p_payload #>> '{shipping_address,name}', ''),
      trim(coalesce(p_payload #>> '{customer,first_name}', '') || ' ' || coalesce(p_payload #>> '{customer,last_name}', '')), '')), '');
  if v_name is null then v_err := v_err || 'Customer name is missing. '; end if;

  v_addr := nullif(trim(concat_ws(', ', nullif(p_payload #>> '{shipping_address,address1}', ''), nullif(p_payload #>> '{shipping_address,address2}', ''))), '');
  if v_addr is null then v_err := v_err || 'Delivery address is missing. '; end if;
  v_city := nullif(p_payload #>> '{shipping_address,city}', '');
  v_pin := nullif(p_payload #>> '{shipping_address,zip}', '');

  if p_state_code is null or p_state_code !~ '^[0-9]{2}$' then
    v_err := v_err || 'Delivery state not recognised (' || coalesce(p_payload #>> '{shipping_address,province}', 'none given') || '). ';
  end if;

  if jsonb_array_length(coalesce(p_payload->'line_items', '[]'::jsonb)) = 0 then
    v_err := v_err || 'The order has no items. ';
  end if;
  for r in
    select lower(trim(coalesce(li->>'sku', ''))) as sku, max(trim(coalesce(li->>'sku', ''))) as raw_sku
      from jsonb_array_elements(coalesce(p_payload->'line_items', '[]'::jsonb)) li
     group by 1
  loop
    if r.sku = '' then
      v_missing := v_missing || '(an item with no SKU) ';
    elsif not exists (select 1 from public.variants v where lower(v.sku) = r.sku and v.active) then
      v_missing := v_missing || r.raw_sku || ' ';
    end if;
  end loop;
  if v_missing <> '' then v_err := v_err || 'SKU not found in the billing app: ' || trim(v_missing) || '. '; end if;

  if v_err <> '' then
    if position('Phone' in v_err) > 0 or position('name is missing' in v_err) > 0 or position('address is missing' in v_err) > 0 then
      v_err := v_err || 'If this happens on every order, Shopify is hiding customer details: approve "Protected customer data" for the app in the Shopify Dev Dashboard.';
    end if;
    perform public.shopify_log(p_webhook_id, 'orders/create', v_sid, v_sname, 'error', trim(v_err), v_payload, null);
    return jsonb_build_object('ok', false, 'error', trim(v_err));
  end if;

  -- ----- amounts and payment type -----
  select string_agg(g, ', ') into v_gateways from jsonb_array_elements_text(coalesce(p_payload->'payment_gateway_names', '[]'::jsonb)) g;
  v_cod := coalesce(v_gateways, '') ~* '(cash on delivery|\mcod\M)';
  v_fin := coalesce(p_payload->>'financial_status', '');
  select coalesce(sum(round((coalesce(nullif(s->>'price', ''), '0'))::numeric * 100)), 0) into v_ship
    from jsonb_array_elements(coalesce(p_payload->'shipping_lines', '[]'::jsonb)) s;
  v_total := round((coalesce(nullif(p_payload->>'total_price', ''), '0'))::numeric * 100);
  v_disc := round((coalesce(nullif(p_payload->>'total_discounts', ''), '0'))::numeric * 100);

  v_note := 'Shopify ' || v_sname
    || case when coalesce((p_payload->>'test')::boolean, false) then ' (TEST ORDER)' else '' end
    || ' | payment: ' || coalesce(nullif(v_gateways, ''), 'unknown') || ' (' || v_fin || ')'
    || case when v_cod then '' when v_fin not in ('paid', 'partially_refunded', 'refunded') then ' | CHECK: not marked paid on Shopify' else '' end
    || case when coalesce((p_payload->>'taxes_included')::boolean, true) then '' else ' | CHECK: Shopify prices do not include tax' end
    || coalesce(' | customer note: ' || nullif(p_payload->>'note', ''), '');

  -- ----- customer, order number, order -----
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

  insert into public.orders(order_no, fy, order_date, channel, customer_id, customer_name, customer_phone, address, city, pincode,
                            state_code, payment_type, shipping_paise, note, shopify_order_id, shopify_order_name,
                            external_total_paise, external_discount_paise)
  values (v_order_no, v_fy, coalesce((p_payload->>'created_at')::timestamptz, now()), 'website', v_cust, v_name, v_phone,
          v_addr, v_city, v_pin, p_state_code, case when v_cod then 'cod' else 'prepaid' end, v_ship::integer, v_note,
          v_sid, v_sname, v_total::integer, v_disc::integer)
  returning id into v_oid;

  -- ----- items: reserve stock. The customer already ordered, so we accept even if the shelf is short. -----
  for r in
    select lower(trim(li->>'sku')) as sku, sum(coalesce((li->>'quantity')::integer, 0)) as qty
      from jsonb_array_elements(p_payload->'line_items') li
     group by 1 order by 1
  loop
    continue when r.qty <= 0;
    select v.id, v.selling_price_paise, p.name into v_vid, v_price, v_pname
      from public.variants v join public.products p on p.id = v.product_id
     where lower(v.sku) = r.sku and v.active limit 1;
    insert into public.order_items(order_id, variant_id, qty, unit_price_paise) values (v_oid, v_vid, r.qty, v_price)
    on conflict (order_id, variant_id) do update set qty = public.order_items.qty + excluded.qty;
    update public.variants set reserved = reserved + r.qty where id = v_vid returning stock - reserved into v_left;
    v_lines := v_lines + 1;
    if v_left < 0 then v_oversold := v_oversold || v_pname || ' (short by ' || (-v_left) || ') '; end if;
  end loop;

  perform public.shopify_log(p_webhook_id, 'orders/create', v_sid, v_sname,
    case when v_oversold <> '' then 'attention' else 'ok' end,
    'Imported as ' || v_order_no || case when v_oversold <> '' then '. NOT ENOUGH STOCK in the shop for: ' || trim(v_oversold) else '' end,
    null, v_oid);
  return jsonb_build_object('ok', true, 'order_id', v_oid, 'order_no', v_order_no, 'lines', v_lines);
end $$;

-- ---------- Order cancelled on Shopify ----------
create or replace function public.shopify_cancel_order(p_shopify_order_id text, p_webhook_id text, p_name text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare o record; ro record; v_name text := coalesce(p_name, '#' || p_shopify_order_id);
begin
  select * into o from public.orders where shopify_order_id = p_shopify_order_id for update;
  if not found then
    update public.shopify_events set status = 'ignored', updated_at = now(),
           message = coalesce(message, '') || ' (order was cancelled on Shopify)'
     where shopify_order_id = p_shopify_order_id and topic = 'orders/create' and status = 'error';
    perform public.shopify_log(p_webhook_id, 'orders/cancelled', p_shopify_order_id, v_name, 'ignored', 'Cancelled on Shopify; it was never imported', null, null);
    return jsonb_build_object('ok', true, 'imported', false);
  end if;
  if o.status = 'cancelled' then
    perform public.shopify_log(p_webhook_id, 'orders/cancelled', p_shopify_order_id, v_name, 'ignored', 'Already cancelled', null, o.id);
    return jsonb_build_object('ok', true);
  end if;
  if o.sale_id is not null then
    perform public.shopify_log(p_webhook_id, 'orders/cancelled', p_shopify_order_id, v_name, 'attention',
      'Cancelled on Shopify but ' || o.order_no || ' already has an invoice. Cancel the bill (Bills page) or make a credit note, and refund the customer if needed.',
      null, o.id);
    return jsonb_build_object('ok', true, 'needs_attention', true);
  end if;
  for ro in select variant_id, qty from public.order_items where order_id = o.id order by variant_id loop
    update public.variants set reserved = greatest(reserved - ro.qty, 0) where id = ro.variant_id;
  end loop;
  update public.orders set status = 'cancelled', cancel_reason = 'Cancelled on Shopify' where id = o.id;
  perform public.shopify_log(p_webhook_id, 'orders/cancelled', p_shopify_order_id, v_name, 'ok',
    o.order_no || ' cancelled and its stock released', null, o.id);
  return jsonb_build_object('ok', true, 'order_id', o.id);
end $$;

-- ---------- Owner retries a failed import (optionally giving the missing phone / state) ----------
create or replace function public.shopify_retry_event(p_webhook_id text, p_phone text default null, p_state_code text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare e record;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  select * into e from public.shopify_events where webhook_id = p_webhook_id for update;
  if not found then raise exception 'Event not found'; end if;
  if e.status <> 'error' or e.topic <> 'orders/create' or e.payload is null then
    raise exception 'Only a failed order import can be retried';
  end if;
  return public.shopify_import_order(e.payload, p_webhook_id, coalesce(nullif(p_state_code, ''), e.payload->>'_state_code'), nullif(p_phone, ''));
end $$;

-- ---------- Queue stock changes for Shopify ----------
create or replace function public.shopify_queue_stock()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.shopify_settings where id = 1 and enabled)
     and exists (select 1 from public.shopify_variant_map where variant_id = new.id) then
    insert into public.shopify_stock_queue(variant_id) values (new.id)
    on conflict (variant_id) do update set queued_at = now(), attempts = 0, last_error = null;
  end if;
  return new;
end $$;
revoke execute on function public.shopify_queue_stock() from public, anon, authenticated;

drop trigger if exists variants_shopify_queue on public.variants;
create trigger variants_shopify_queue
  after update of stock, reserved on public.variants
  for each row when (old.stock is distinct from new.stock or old.reserved is distinct from new.reserved)
  execute function public.shopify_queue_stock();

-- ---------- Who may run what ----------
revoke execute on function public.shopify_import_order(jsonb, text, text, text) from public, anon, authenticated;
revoke execute on function public.shopify_cancel_order(text, text, text) from public, anon, authenticated;
grant execute on function public.shopify_import_order(jsonb, text, text, text) to service_role;
grant execute on function public.shopify_cancel_order(text, text, text) to service_role;
revoke execute on function public.shopify_retry_event(text, text, text) from public, anon;
grant execute on function public.shopify_retry_event(text, text, text) to authenticated;
