-- Step 7: reports. Everything here is OWNER ONLY: for anyone else the functions return no rows.
-- Money is integer paise. Days are Indian days (Asia/Kolkata). Cancelled bills are left out.
-- Returns (credit notes) are counted on the day the credit note was made.

create or replace function public.ist_start(d date)
returns timestamptz language sql immutable as $$ select d::timestamp at time zone 'Asia/Kolkata' $$;

create or replace function public.ist_day(t timestamptz)
returns date language sql immutable as $$ select (t at time zone 'Asia/Kolkata')::date $$;

-- 1. Sales by day (days with no sales show as zero)
create or replace function public.report_sales_by_day(p_from date, p_to date)
returns table(day date, bills bigint, pieces bigint, subtotal_paise bigint, discount_paise bigint,
              shipping_paise bigint, sales_paise bigint, returns_paise bigint, net_paise bigint)
language sql stable security definer set search_path = public as $$
  with s as (
    select public.ist_day(sa.sale_date) as d, count(*) as bills, sum(sa.subtotal_paise) as subtotal,
           sum(sa.item_discount_paise + sa.bill_discount_paise) as disc, sum(sa.shipping_paise) as ship,
           sum(sa.total_paise) as tot
      from public.sales sa
     where sa.status = 'completed' and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
     group by 1
  ), p as (
    select public.ist_day(sa.sale_date) as d, sum(si.qty) as pieces
      from public.sale_items si join public.sales sa on sa.id = si.sale_id
     where sa.status = 'completed' and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
     group by 1
  ), r as (
    select public.ist_day(cn.note_date) as d, sum(cn.total_paise) as ret
      from public.credit_notes cn
     where cn.note_date >= public.ist_start(p_from) and cn.note_date < public.ist_start(p_to + 1)
     group by 1
  )
  select g.day, coalesce(s.bills, 0)::bigint, coalesce(p.pieces, 0)::bigint, coalesce(s.subtotal, 0)::bigint,
         coalesce(s.disc, 0)::bigint, coalesce(s.ship, 0)::bigint, coalesce(s.tot, 0)::bigint,
         coalesce(r.ret, 0)::bigint, (coalesce(s.tot, 0) - coalesce(r.ret, 0))::bigint
    from (select generate_series(p_from, p_to, interval '1 day')::date as day) g
    left join s on s.d = g.day left join p on p.d = g.day left join r on r.d = g.day
   where public.is_owner() and p_to >= p_from and p_to - p_from <= 400
   order by g.day;
$$;

-- 2. Sales by channel
create or replace function public.report_by_channel(p_from date, p_to date)
returns table(channel text, bills bigint, sales_paise bigint, returns_paise bigint, net_paise bigint)
language sql stable security definer set search_path = public as $$
  with s as (
    select sa.channel, count(*) as bills, sum(sa.total_paise) as tot
      from public.sales sa
     where sa.status = 'completed' and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
     group by 1
  ), r as (
    select sa.channel, sum(cn.total_paise) as ret
      from public.credit_notes cn join public.sales sa on sa.id = cn.sale_id
     where cn.note_date >= public.ist_start(p_from) and cn.note_date < public.ist_start(p_to + 1)
     group by 1
  )
  select c.channel, coalesce(s.bills, 0)::bigint, coalesce(s.tot, 0)::bigint, coalesce(r.ret, 0)::bigint,
         (coalesce(s.tot, 0) - coalesce(r.ret, 0))::bigint
    from (values ('shop'), ('website'), ('whatsapp'), ('instagram'), ('marketplace')) c(channel)
    left join s on s.channel = c.channel left join r on r.channel = c.channel
   where public.is_owner()
   order by c.channel;
$$;

-- 3. Money by payment mode: sales payments, dues received from customers, refunds paid out
create or replace function public.report_by_payment(p_from date, p_to date)
returns table(mode text, sales_paise bigint, dues_received_paise bigint, refunded_paise bigint, net_paise bigint)
language sql stable security definer set search_path = public as $$
  with a as (
    select py.mode as m, sum(py.amount_paise) as v
      from public.payments py join public.sales sa on sa.id = py.sale_id
     where sa.status = 'completed' and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
     group by 1
  ), b as (
    select le.mode as m, sum(-le.amount_paise) as v
      from public.ledger_entries le
     where le.kind = 'payment' and le.entry_date >= public.ist_start(p_from) and le.entry_date < public.ist_start(p_to + 1)
     group by 1
  ), c as (
    select cn.refund_mode as m, sum(cn.total_paise) as v
      from public.credit_notes cn
     where cn.refund_mode in ('cash', 'upi', 'card')
       and cn.note_date >= public.ist_start(p_from) and cn.note_date < public.ist_start(p_to + 1)
     group by 1
  )
  select md.m, coalesce(a.v, 0)::bigint, coalesce(b.v, 0)::bigint, coalesce(c.v, 0)::bigint,
         (case when md.m in ('cash', 'upi', 'card') then coalesce(a.v, 0) + coalesce(b.v, 0) - coalesce(c.v, 0)
               else coalesce(a.v, 0) end)::bigint
    from (values ('cash'), ('upi'), ('card'), ('credit'), ('credit_note')) md(m)
    left join a on a.m = md.m left join b on b.m = md.m left join c on c.m = md.m
   where public.is_owner()
   order by array_position(array['cash', 'upi', 'card', 'credit', 'credit_note'], md.m);
$$;

-- 4. GST summary by HSN and rate: sales + shipping (service code 9965) minus returns
create or replace function public.report_gst(p_from date, p_to date)
returns table(hsn text, gst_rate numeric, taxable_paise bigint, cgst_paise bigint, sgst_paise bigint,
              igst_paise bigint, tax_paise bigint, value_paise bigint)
language sql stable security definer set search_path = public as $$
  with x as (
    select coalesce(si.hsn_code, '') as hsn, si.gst_rate as rate, si.taxable_paise::bigint as t,
           si.cgst_paise::bigint as c, si.sgst_paise::bigint as s, si.igst_paise::bigint as i
      from public.sale_items si join public.sales sa on sa.id = si.sale_id
     where sa.status = 'completed' and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
    union all
    select '9965', sa.shipping_gst_rate, sa.shipping_taxable_paise::bigint,
           (case when sa.is_igst then 0 else sa.shipping_gst_paise / 2 end)::bigint,
           (case when sa.is_igst then 0 else sa.shipping_gst_paise - sa.shipping_gst_paise / 2 end)::bigint,
           (case when sa.is_igst then sa.shipping_gst_paise else 0 end)::bigint
      from public.sales sa
     where sa.status = 'completed' and sa.shipping_paise > 0
       and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
    union all
    select coalesce(ci.hsn_code, ''), ci.gst_rate, -ci.taxable_paise::bigint, -ci.cgst_paise::bigint,
           -ci.sgst_paise::bigint, -ci.igst_paise::bigint
      from public.credit_note_items ci join public.credit_notes cn on cn.id = ci.credit_note_id
     where cn.note_date >= public.ist_start(p_from) and cn.note_date < public.ist_start(p_to + 1)
  )
  select x.hsn, x.rate, sum(x.t)::bigint, sum(x.c)::bigint, sum(x.s)::bigint, sum(x.i)::bigint,
         sum(x.c + x.s + x.i)::bigint, sum(x.t + x.c + x.s + x.i)::bigint
    from x
   where public.is_owner()
   group by x.hsn, x.rate
   order by x.hsn, x.rate;
$$;

-- 5. Stock value now, by category (selling value includes GST, like prices)
create or replace function public.report_stock_value()
returns table(category text, variants bigint, pieces bigint, cost_paise bigint, selling_paise bigint, mrp_paise bigint)
language sql stable security definer set search_path = public as $$
  select coalesce(p.category, '(no category)'), count(*) filter (where v.stock > 0)::bigint, coalesce(sum(v.stock), 0)::bigint,
         coalesce(sum(v.stock::bigint * coalesce(vc.purchase_cost_paise, 0)), 0)::bigint,
         coalesce(sum(v.stock::bigint * v.selling_price_paise), 0)::bigint,
         coalesce(sum(v.stock::bigint * v.mrp_paise), 0)::bigint
    from public.variants v
    join public.products p on p.id = v.product_id
    left join public.variant_costs vc on vc.variant_id = v.id
   where public.is_owner()
   group by 1
   order by 1;
$$;

-- 6. Item performance (best and slow sellers, with profit). Net of returns. Profit = taxable value - cost.
create or replace function public.report_items(p_from date, p_to date)
returns table(variant_id uuid, product text, size text, colour text, sku text, category text, stock integer,
              qty bigint, revenue_paise bigint, taxable_paise bigint, cost_paise bigint, profit_paise bigint,
              last_sold date)
language sql stable security definer set search_path = public as $$
  with sold as (
    select si.variant_id, sum(si.qty) as q, sum(si.line_total_paise) as rev, sum(si.taxable_paise) as tax,
           sum(si.qty::bigint * coalesce(c.unit_cost_paise, 0)) as cogs, max(sa.sale_date) as last_sold
      from public.sale_items si
      join public.sales sa on sa.id = si.sale_id
      left join public.sale_item_costs c on c.sale_item_id = si.id
     where sa.status = 'completed' and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
     group by 1
  ), ret as (
    -- damaged pieces that were not restocked keep their cost: the shop lost them
    select ci.variant_id, sum(ci.qty) as q, sum(ci.line_total_paise) as rev, sum(ci.taxable_paise) as tax,
           sum(case when ci.restocked then ci.qty::bigint * coalesce(c.unit_cost_paise, 0) else 0 end) as cogs
      from public.credit_note_items ci
      join public.credit_notes cn on cn.id = ci.credit_note_id
      left join public.sale_item_costs c on c.sale_item_id = ci.sale_item_id
     where cn.note_date >= public.ist_start(p_from) and cn.note_date < public.ist_start(p_to + 1)
     group by 1
  )
  select v.id, p.name, v.size, v.colour, v.sku, coalesce(p.category, ''), v.stock,
         (coalesce(sold.q, 0) - coalesce(ret.q, 0))::bigint,
         (coalesce(sold.rev, 0) - coalesce(ret.rev, 0))::bigint,
         (coalesce(sold.tax, 0) - coalesce(ret.tax, 0))::bigint,
         (coalesce(sold.cogs, 0) - coalesce(ret.cogs, 0))::bigint,
         (coalesce(sold.tax, 0) - coalesce(ret.tax, 0) - coalesce(sold.cogs, 0) + coalesce(ret.cogs, 0))::bigint,
         public.ist_day(sold.last_sold)
    from public.variants v
    join public.products p on p.id = v.product_id
    left join sold on sold.variant_id = v.id
    left join ret on ret.variant_id = v.id
   where public.is_owner()
   order by 8 desc, p.name, v.size, v.colour, v.id;
$$;

-- 7. Profit by day: goods only (taxable value minus cost). Shipping and shop expenses are not included.
create or replace function public.report_profit_by_day(p_from date, p_to date)
returns table(day date, revenue_paise bigint, cost_paise bigint, profit_paise bigint)
language sql stable security definer set search_path = public as $$
  with s as (
    select public.ist_day(sa.sale_date) as d, sum(si.taxable_paise) as rev,
           sum(si.qty::bigint * coalesce(c.unit_cost_paise, 0)) as cogs
      from public.sale_items si
      join public.sales sa on sa.id = si.sale_id
      left join public.sale_item_costs c on c.sale_item_id = si.id
     where sa.status = 'completed' and sa.sale_date >= public.ist_start(p_from) and sa.sale_date < public.ist_start(p_to + 1)
     group by 1
  ), r as (
    select public.ist_day(cn.note_date) as d, sum(ci.taxable_paise) as rev,
           sum(case when ci.restocked then ci.qty::bigint * coalesce(c.unit_cost_paise, 0) else 0 end) as cogs
      from public.credit_note_items ci
      join public.credit_notes cn on cn.id = ci.credit_note_id
      left join public.sale_item_costs c on c.sale_item_id = ci.sale_item_id
     where cn.note_date >= public.ist_start(p_from) and cn.note_date < public.ist_start(p_to + 1)
     group by 1
  )
  select g.day, (coalesce(s.rev, 0) - coalesce(r.rev, 0))::bigint, (coalesce(s.cogs, 0) - coalesce(r.cogs, 0))::bigint,
         (coalesce(s.rev, 0) - coalesce(r.rev, 0) - coalesce(s.cogs, 0) + coalesce(r.cogs, 0))::bigint
    from (select generate_series(p_from, p_to, interval '1 day')::date as day) g
    left join s on s.d = g.day left join r on r.d = g.day
   where public.is_owner() and p_to >= p_from and p_to - p_from <= 400
   order by g.day;
$$;

-- 8. Invoice, credit note and order counters (not readable as tables) for the backup
create or replace function public.backup_counters()
returns table(counter text, fy text, last_no integer)
language sql stable security definer set search_path = public as $$
  select 'invoice'::text, c.fy, c.last_no from public.invoice_counters c where public.is_owner()
  union all select 'credit_note', c.fy, c.last_no from public.cn_counters c where public.is_owner()
  union all select 'order', c.fy, c.last_no from public.order_counters c where public.is_owner();
$$;

revoke execute on function public.report_sales_by_day(date, date) from public, anon;
revoke execute on function public.report_by_channel(date, date) from public, anon;
revoke execute on function public.report_by_payment(date, date) from public, anon;
revoke execute on function public.report_gst(date, date) from public, anon;
revoke execute on function public.report_stock_value() from public, anon;
revoke execute on function public.report_items(date, date) from public, anon;
revoke execute on function public.report_profit_by_day(date, date) from public, anon;
revoke execute on function public.backup_counters() from public, anon;
grant execute on function public.report_sales_by_day(date, date) to authenticated;
grant execute on function public.report_by_channel(date, date) to authenticated;
grant execute on function public.report_by_payment(date, date) to authenticated;
grant execute on function public.report_gst(date, date) to authenticated;
grant execute on function public.report_stock_value() to authenticated;
grant execute on function public.report_items(date, date) to authenticated;
grant execute on function public.report_profit_by_day(date, date) to authenticated;
grant execute on function public.backup_counters() to authenticated;

-- The backup button reads every table as the owner. Make sure the table rights exist
-- (Row Level Security still decides who may see which rows: cashiers still cannot read costs).
grant select on public.profiles, public.products, public.variants, public.variant_costs,
  public.stock_movements, public.customers, public.sales, public.sale_items, public.sale_item_costs,
  public.payments, public.credit_notes, public.credit_note_items, public.ledger_entries,
  public.suppliers, public.purchases, public.purchase_items, public.orders, public.order_items,
  public.shop_settings, public.gst_slab_rules to authenticated;
