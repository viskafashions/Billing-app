-- SECURITY CHECK. Paste ALL of this into Supabase > SQL Editor and click Run.
-- It only READS data (the few test "writes" are refused or rolled back). Nothing is changed.
-- Look at the result of the LAST query: every line should say PASS.
-- Needs at least one cashier login to exist (Authentication > Users > Add user) for the cashier tests.

create or replace function pg_temp.security_check()
returns table(result text) language plpgsql as $f$
declare
  n bigint; v uuid; cashier uuid;
begin
  -- ---------- A. Structure ----------
  select count(*) into n from pg_class c join pg_namespace s on s.oid = c.relnamespace
   where s.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': tables without Row Level Security: ' || n || ' (want 0)';

  select count(*) into n from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'anon';
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': table rights held by logged-out visitors: ' || n || ' (want 0)';

  select count(*) into n from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'authenticated' and privilege_type in ('DELETE', 'TRUNCATE');
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': logged-in users with DELETE/TRUNCATE rights on any table: ' || n || ' (want 0)';

  select count(*) into n from information_schema.role_table_grants
   where table_schema = 'public' and grantee = 'authenticated' and privilege_type in ('INSERT', 'UPDATE')
     and table_name not in ('products', 'profiles', 'shop_settings', 'shopify_settings', 'gst_slab_rules', 'suppliers');
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': logged-in users who can write straight into other tables: ' || n || ' (want 0)';

  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.prokind = 'f'
     and has_function_privilege('anon', p.oid, 'execute');
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': functions a logged-out visitor can run: ' || n || ' (want 0)';

  select count(*) into n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.prosecdef
     and (p.proconfig is null or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': security-definer functions without a fixed search_path: ' || n || ' (want 0)';

  select count(*) into n from pg_trigger where tgname in ('credit_notes_refund_cap', 'sales_cashier_discount') and not tgisinternal;
  return next (case when n = 2 then 'PASS' else 'FAIL' end) || ': safety triggers from 0008 installed: ' || n || ' (want 2)';

  -- ---------- B. Logged-out visitor ----------
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
  begin
    perform 1 from public.sales limit 1;
    return next 'FAIL: logged-out visitor can read bills';
  exception when others then
    return next 'PASS: logged-out visitor cannot read bills';
  end;
  begin
    perform public.create_sale('[]'::jsonb, '[]'::jsonb, 0, null, null, 'shop', null);
    return next 'FAIL: logged-out visitor can run create_sale';
  exception when others then
    return next (case when sqlerrm ilike '%permission denied%' then 'PASS' else 'CHECK' end) || ': logged-out visitor running create_sale was refused with: ' || sqlerrm;
  end;
  reset role;

  -- ---------- C. Cashier ----------
  select id into cashier from public.profiles where role = 'cashier' limit 1;
  if cashier is null then
    return next 'SKIPPED: no cashier user exists yet. Add one under Authentication > Users and run this again.';
    return;
  end if;
  select id into v from public.variants limit 1;

  perform set_config('request.jwt.claims', json_build_object('sub', cashier, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin select count(*) into n from public.variant_costs; exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier sees purchase costs in ' || n || ' rows (want 0)';
  begin select count(*) into n from public.sale_item_costs; exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier sees sold-item costs in ' || n || ' rows (want 0)';
  begin select count(*) into n from public.purchases; exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier sees purchases in ' || n || ' rows (want 0)';
  begin select count(*) into n from public.report_sales_by_day(current_date - 30, current_date); exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier gets ' || n || ' rows from the sales report (want 0)';
  begin select count(*) into n from public.report_stock_value(); exception when others then n := 0; end;
  begin select count(*) into n from public.shopify_events; exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier sees ' || n || ' Shopify messages (want 0)';
  begin select count(*) into n from public.shopify_order_history; exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier sees ' || n || ' past Shopify orders (want 0)';
  begin select count(*) into n from public.shopify_settings; exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier sees the Shopify settings in ' || n || ' rows (want 0)';
  begin perform public.shopify_import_order('{"id": 1}'::jsonb, 'security-test');
    return next 'FAIL: cashier can run shopify_import_order';
  exception when others then
    return next (case when sqlerrm ilike '%permission%' then 'PASS' else 'CHECK' end) || ': cashier running shopify_import_order was refused with: ' || sqlerrm;
  end;

  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier gets ' || n || ' rows from the stock value report (want 0)';

  begin
    update public.variants set stock = stock + 1; get diagnostics n = row_count;
  exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier changed stock directly in ' || n || ' rows (want 0)';
  begin
    update public.sales set total_paise = total_paise; get diagnostics n = row_count;
  exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier edited saved bills directly in ' || n || ' rows (want 0)';
  begin
    delete from public.sales; get diagnostics n = row_count;
  exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier deleted ' || n || ' bills directly (want 0)';
  begin
    update public.profiles set role = 'owner' where id = cashier; get diagnostics n = row_count;
  exception when others then n := 0; end;
  return next (case when n = 0 then 'PASS' else 'FAIL' end) || ': cashier made themselves owner in ' || n || ' rows (want 0)';

  begin perform public.adjust_stock(v, 1, 'adjustment', 'security test');
    return next 'FAIL: cashier can adjust stock';
  exception when others then
    return next (case when sqlerrm ilike '%owner%' or sqlerrm ilike '%permission%' then 'PASS' else 'CHECK' end) || ': cashier adjusting stock was refused with: ' || sqlerrm;
  end;
  begin perform public.cancel_sale((select id from public.sales limit 1), 'security test');
    return next 'FAIL: cashier can cancel a bill';
  exception when others then
    return next (case when sqlerrm ilike '%owner%' or sqlerrm ilike '%permission%' then 'PASS' else 'CHECK' end) || ': cashier cancelling a bill was refused with: ' || sqlerrm;
  end;
  begin perform public.create_purchase(null::uuid, null, null::date, '[]'::jsonb, 0, 'cash', null, false);
    return next 'FAIL: cashier can run create_purchase';
  exception when others then
    return next (case when sqlerrm ilike '%owner%' or sqlerrm ilike '%permission%' then 'PASS' else 'CHECK' end) || ': cashier creating a purchase was refused with: ' || sqlerrm;
  end;

  reset role;
  return;
end $f$;

-- Rolls back anything a test might have changed by mistake.
begin;
select * from pg_temp.security_check();
rollback;

-- EXTRA: everyone who can log in. Anyone here you do not know = remove them in Authentication > Users.
select u.email, p.role, u.created_at, u.last_sign_in_at
  from public.profiles p join auth.users u on u.id = p.id order by u.created_at;
