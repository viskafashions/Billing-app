-- 0010: archive of PAST Shopify orders (read-only history). Safe to run again.
-- These rows do not touch stock, invoices, GST or reports. They are only for looking up what a customer ordered before.
create table if not exists public.shopify_order_history (
  shopify_order_id text primary key,
  name text not null,
  ordered_at timestamptz,
  cancelled_at timestamptz,
  customer_name text,
  phone text,
  email text,
  city text,
  state text,
  pincode text,
  total_paise bigint not null default 0,
  discount_paise bigint not null default 0,
  shipping_paise bigint not null default 0,
  currency text,
  payment_status text,
  fulfillment_status text,
  gateway text,
  is_test boolean not null default false,
  items jsonb not null default '[]'::jsonb,
  imported_at timestamptz not null default now()
);
create index if not exists shopify_history_phone_idx on public.shopify_order_history(phone);
create index if not exists shopify_history_date_idx on public.shopify_order_history(ordered_at desc);

alter table public.shopify_order_history enable row level security;
drop policy if exists "owner reads shopify history" on public.shopify_order_history;
create policy "owner reads shopify history" on public.shopify_order_history for select to authenticated using (public.is_owner());
-- No write policies: only the server function writes here.

revoke all on public.shopify_order_history from anon;
revoke insert, update, delete, truncate, references, trigger on public.shopify_order_history from authenticated;
grant select on public.shopify_order_history to authenticated;
grant select, insert, update, delete on public.shopify_order_history to service_role;

-- Make sure the server role can use everything (new Supabase projects do not grant this by default).
grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
