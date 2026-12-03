-- Step 2: products, variants, stock log. Money is integer paise.
-- All writes go through functions that check the user is the owner.

create sequence if not exists public.code_seq start 100001;

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  brand text,
  category text,
  hsn_code text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  size text not null default '',
  colour text not null default '',
  sku text not null unique,
  barcode text not null unique,
  mrp_paise integer not null check (mrp_paise >= 0),
  selling_price_paise integer not null check (selling_price_paise >= 0),
  stock integer not null default 0 check (stock >= 0),
  low_stock_level integer not null default 2 check (low_stock_level >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (product_id, size, colour)
);

-- Purchase cost lives in its own table so cashiers cannot see it
create table if not exists public.variant_costs (
  variant_id uuid primary key references public.variants(id) on delete cascade,
  purchase_cost_paise integer not null default 0 check (purchase_cost_paise >= 0)
);

create table if not exists public.stock_movements (
  id bigint generated always as identity primary key,
  variant_id uuid not null references public.variants(id),
  qty_change integer not null check (qty_change <> 0),
  stock_after integer not null,
  reason text not null check (reason in ('opening','purchase','sale','return','adjustment','damage')),
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists stock_movements_variant_idx on public.stock_movements(variant_id, created_at desc);

-- Row Level Security
alter table public.products enable row level security;
alter table public.variants enable row level security;
alter table public.variant_costs enable row level security;
alter table public.stock_movements enable row level security;

drop policy if exists "read products" on public.products;
create policy "read products" on public.products for select to authenticated using (true);
drop policy if exists "owner edits products" on public.products;
create policy "owner edits products" on public.products for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

drop policy if exists "read variants" on public.variants;
create policy "read variants" on public.variants for select to authenticated using (true);

drop policy if exists "owner reads costs" on public.variant_costs;
create policy "owner reads costs" on public.variant_costs for select to authenticated using (public.is_owner());

drop policy if exists "read stock movements" on public.stock_movements;
create policy "read stock movements" on public.stock_movements for select to authenticated using (true);
-- No insert/update/delete policies on variants, costs or movements: only the functions below can write.

-- Find or create a product
create or replace function public.get_or_create_product(p_name text, p_brand text, p_category text, p_hsn text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if nullif(trim(coalesce(p_name,'')),'') is null then raise exception 'Product name is required'; end if;
  select id into v_id from public.products
   where lower(name) = lower(trim(p_name))
     and lower(coalesce(brand,'')) = lower(trim(coalesce(p_brand,'')))
   limit 1;
  if v_id is null then
    insert into public.products(name, brand, category, hsn_code)
    values (trim(p_name), nullif(trim(coalesce(p_brand,'')),''), nullif(trim(coalesce(p_category,'')),''), nullif(trim(coalesce(p_hsn,'')),''))
    returning id into v_id;
  end if;
  return v_id;
end $$;

-- Create (p_id null) or edit a variant, with cost and opening stock, in one transaction
create or replace function public.save_variant(
  p_id uuid, p_product_id uuid, p_size text, p_colour text, p_sku text, p_barcode text,
  p_mrp_paise integer, p_price_paise integer, p_cost_paise integer, p_low_stock integer, p_opening_stock integer
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_sku text := nullif(trim(coalesce(p_sku,'')),'');
  v_barcode text := nullif(trim(coalesce(p_barcode,'')),'');
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if p_price_paise > p_mrp_paise then raise exception 'Selling price cannot be higher than MRP'; end if;

  if p_id is null then
    v_sku := coalesce(v_sku, 'SKU' || nextval('public.code_seq'));
    v_barcode := coalesce(v_barcode, 'SB' || lpad(nextval('public.code_seq')::text, 7, '0'));
    insert into public.variants(product_id, size, colour, sku, barcode, mrp_paise, selling_price_paise, low_stock_level)
    values (p_product_id, coalesce(trim(p_size),''), coalesce(trim(p_colour),''), v_sku, v_barcode,
            p_mrp_paise, p_price_paise, coalesce(p_low_stock, 2))
    returning id into v_id;
    insert into public.variant_costs(variant_id, purchase_cost_paise) values (v_id, coalesce(p_cost_paise,0));
    if coalesce(p_opening_stock,0) > 0 then
      update public.variants set stock = p_opening_stock where id = v_id;
      insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
      values (v_id, p_opening_stock, p_opening_stock, 'opening', 'Opening stock');
    end if;
  else
    update public.variants set
      product_id = p_product_id,
      size = coalesce(trim(p_size),''),
      colour = coalesce(trim(p_colour),''),
      sku = coalesce(v_sku, sku),
      barcode = coalesce(v_barcode, barcode),
      mrp_paise = p_mrp_paise,
      selling_price_paise = p_price_paise,
      low_stock_level = coalesce(p_low_stock, low_stock_level)
    where id = p_id returning id into v_id;
    if v_id is null then raise exception 'Item not found'; end if;
    insert into public.variant_costs(variant_id, purchase_cost_paise) values (v_id, coalesce(p_cost_paise,0))
    on conflict (variant_id) do update set purchase_cost_paise = excluded.purchase_cost_paise;
  end if;
  return v_id;
exception when unique_violation then
  raise exception 'SKU or barcode already used, or this size and colour already exists for the product';
end $$;

-- Change stock (owner only). Every change is logged.
create or replace function public.adjust_stock(p_variant_id uuid, p_qty_change integer, p_reason text, p_note text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_stock integer;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if p_qty_change = 0 then raise exception 'Quantity change cannot be zero'; end if;
  if p_reason not in ('opening','adjustment','damage') then raise exception 'Reason not allowed here'; end if;
  select stock into v_stock from public.variants where id = p_variant_id for update;
  if not found then raise exception 'Item not found'; end if;
  if v_stock + p_qty_change < 0 then raise exception 'Stock cannot go below zero (current stock is %)', v_stock; end if;
  update public.variants set stock = v_stock + p_qty_change where id = p_variant_id;
  insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
  values (p_variant_id, p_qty_change, v_stock + p_qty_change, p_reason, p_note);
  return v_stock + p_qty_change;
end $$;

-- Only logged-in users may call these (the functions themselves also check for owner)
revoke execute on function public.get_or_create_product(text,text,text,text) from public, anon;
revoke execute on function public.save_variant(uuid,uuid,text,text,text,text,integer,integer,integer,integer,integer) from public, anon;
revoke execute on function public.adjust_stock(uuid,integer,text,text) from public, anon;
grant execute on function public.get_or_create_product(text,text,text,text) to authenticated;
grant execute on function public.save_variant(uuid,uuid,text,text,text,text,integer,integer,integer,integer,integer) to authenticated;
grant execute on function public.adjust_stock(uuid,integer,text,text) to authenticated;
