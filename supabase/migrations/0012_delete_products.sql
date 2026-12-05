-- 0012: delete products that were never used; hide (deactivate) the ones that have history. Safe to run again.
-- RULE kept: anything that appears on a bill, credit note, purchase or online order is NEVER deleted. It is hidden instead,
-- so old bills stay correct. Only owners can call this.
create or replace function public.remove_variants(p_ids uuid[])
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid; v_used boolean; v_deleted integer := 0; v_hidden integer := 0; v_products integer := 0; v_pid uuid;
begin
  if not public.is_owner() then raise exception 'Only the owner can do this'; end if;
  if p_ids is null or coalesce(array_length(p_ids, 1), 0) = 0 then raise exception 'Nothing selected'; end if;
  if array_length(p_ids, 1) > 2000 then raise exception 'Select at most 2000 items at a time'; end if;

  for v_id in select distinct x from unnest(p_ids) x order by 1 loop
    select product_id into v_pid from public.variants where id = v_id for update;
    if not found then continue; end if;

    v_used := exists (select 1 from public.sale_items where variant_id = v_id)
           or exists (select 1 from public.credit_note_items where variant_id = v_id)
           or exists (select 1 from public.purchase_items where variant_id = v_id)
           or exists (select 1 from public.order_items where variant_id = v_id)
           or exists (select 1 from public.stock_movements where variant_id = v_id and reason <> 'opening');

    if v_used then
      update public.variants set active = false where id = v_id and active;
      v_hidden := v_hidden + 1;
    else
      if to_regclass('public.shopify_stock_queue') is not null then
        execute 'delete from public.shopify_stock_queue where variant_id = $1' using v_id;
      end if;
      delete from public.stock_movements where variant_id = v_id;
      delete from public.variant_costs where variant_id = v_id;
      if to_regclass('public.shopify_variant_map') is not null then
        execute 'delete from public.shopify_variant_map where variant_id = $1' using v_id;
      end if;
      delete from public.variants where id = v_id;
      v_deleted := v_deleted + 1;
      if not exists (select 1 from public.variants where product_id = v_pid) then
        delete from public.products where id = v_pid;
        v_products := v_products + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('deleted', v_deleted, 'hidden', v_hidden, 'products_removed', v_products);
end $$;
revoke all on function public.remove_variants(uuid[]) from public, anon;
grant execute on function public.remove_variants(uuid[]) to authenticated;
