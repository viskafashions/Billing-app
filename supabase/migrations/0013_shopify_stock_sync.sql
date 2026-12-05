-- 0013: bring Shopify's stock numbers into the app. Safe to run again.
-- p_rows = [{"variant_id": "...", "available": 5}, ...]  ("available" = what Shopify shows as available at the location)
-- The app sends Shopify (stock - reserved), so the matching app stock is  available + reserved.
--   p_overwrite = false : only items that have 0 stock in the app are filled (logged as opening stock).
--   p_overwrite = true  : every listed item is made equal to Shopify (logged as an adjustment).
create or replace function public.shopify_sync_stock_from(p_rows jsonb, p_overwrite boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; v_stock integer; v_res integer; v_new integer; v_filled integer := 0; v_changed integer := 0;
begin
  for r in
    select (e->>'variant_id')::uuid as vid, greatest(coalesce((e->>'available')::integer, 0), 0) as avail
      from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) e
     order by 1
  loop
    select stock, reserved into v_stock, v_res from public.variants where id = r.vid for update;
    if not found then continue; end if;
    v_new := r.avail + v_res;
    if p_overwrite then
      if v_new <> v_stock then
        update public.variants set stock = v_new where id = r.vid;
        insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
        values (r.vid, v_new - v_stock, v_new, 'adjustment', 'Made equal to Shopify stock');
        v_changed := v_changed + 1;
      end if;
    elsif v_stock = 0 and r.avail > 0 then
      update public.variants set stock = v_new where id = r.vid;
      insert into public.stock_movements(variant_id, qty_change, stock_after, reason, note)
      values (r.vid, v_new, v_new, 'opening', 'Opening stock copied from Shopify');
      v_filled := v_filled + 1;
    end if;
  end loop;
  return jsonb_build_object('filled', v_filled, 'changed', v_changed);
end $$;
revoke all on function public.shopify_sync_stock_from(jsonb, boolean) from public, anon, authenticated;
grant execute on function public.shopify_sync_stock_from(jsonb, boolean) to service_role;
