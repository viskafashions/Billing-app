-- 0011: one-time copy of Shopify's stock numbers into the app as OPENING stock. Safe to run again.
-- Only items whose stock in the app is exactly 0 are filled. Nothing that already has stock is changed.
create or replace function public.shopify_set_opening_stock(p_rows jsonb)
returns integer
language plpgsql security definer set search_path = public as $$
declare r record; n integer := 0;
begin
  for r in
    select (e->>'variant_id')::uuid as vid, (e->>'qty')::integer as qty
      from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) e
     order by 1
  loop
    continue when r.qty is null or r.qty <= 0;
    update public.variants set stock = r.qty where id = r.vid and stock = 0;
    if found then
      insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
      values (r.vid, r.qty, r.qty, 'opening', 'Opening stock copied from Shopify');
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.shopify_set_opening_stock(jsonb) from public, anon, authenticated;
grant execute on function public.shopify_set_opening_stock(jsonb) to service_role;
