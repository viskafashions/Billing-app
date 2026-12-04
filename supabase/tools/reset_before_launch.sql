-- RESET BEFORE LAUNCH: erases test bills, returns, orders, purchases, customers, stock history and
-- restarts invoice numbers at 000001. Run it ONCE, after testing and BEFORE the first real bill.
--
-- NEVER run this after real bills exist: it cannot be undone and it destroys legal records.
-- Take a backup first (Reports > Backup) so you can look at what was erased.
--
-- KEPT: logins and roles, shop settings, GST rules, suppliers.
-- KEPT unless you switch it on below: products, sizes/colours, prices, purchase costs, stock counts.
--   (Test sales lowered the stock counts of products they used. If you keep your products, fix their stock
--   with Adjust stock. Easiest clean start: set wipe_catalogue to true, then import your real Excel again.)
--
-- HOW: 1) change the phrase on the line marked (1)  2) choose true/false on the line marked (2)  3) Run.

do $$
declare
  confirm_phrase text    := 'TYPE-HERE';   -- (1) change to exactly:  DELETE ALL TEST DATA
  wipe_catalogue boolean := false;         -- (2) true = also erase all products, sizes/colours and costs
  max_bills      integer := 200;           -- safety: refuses if there are more bills than this (looks like real data)
  n integer;
begin
  if confirm_phrase <> 'DELETE ALL TEST DATA' then
    raise exception 'Nothing was erased. Change the phrase on the line marked (1) to: DELETE ALL TEST DATA';
  end if;
  select count(*) into n from public.sales;
  if n > max_bills then
    raise exception 'Nothing was erased. There are % bills, which looks like real data, not testing.', n;
  end if;

  truncate table
    public.payments, public.sale_item_costs, public.sale_items, public.credit_note_items, public.credit_notes,
    public.ledger_entries, public.order_items, public.orders, public.purchase_items, public.purchases,
    public.sales, public.stock_movements, public.customers,
    public.invoice_counters, public.cn_counters, public.order_counters
    restart identity;

  update public.variants set reserved = 0;

  if wipe_catalogue then
    truncate table public.variant_costs, public.variants, public.products restart identity cascade;
  end if;

  raise notice 'Done. Test data erased%.', case when wipe_catalogue then ' (including all products)' else '' end;
end $$;

-- Check: all of these should show 0
select (select count(*) from public.sales) as bills,
       (select count(*) from public.orders) as orders,
       (select count(*) from public.customers) as customers,
       (select count(*) from public.invoice_counters) as invoice_counters;
