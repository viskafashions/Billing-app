-- Sends stock changes to Shopify about once a minute (only when something is waiting).
-- Run ONCE in Supabase > SQL Editor, AFTER you have deployed the shopify-sync function.
-- Replace the two things in capitals first:
--   YOUR-PROJECT-REF  = the part before .supabase.co in your project address
--   YOUR-SYNC-SECRET  = the same SYNC_SECRET you set with "supabase secrets set"
-- If the first line fails, switch the two extensions on under Database > Extensions (pg_cron and pg_net) and run again.

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

select cron.schedule(
  'shopify-stock-sync',
  '* * * * *',
  $job$
    select net.http_post(
      url := 'https://luhnnwxpsrwkknztxuoc.supabase.co/functions/v1/shopify-sync',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', '7cd168a98a1ec17a1b6959e06cdb17dd29ffea698592f7d8'),
      body := '{"action":"process"}'::jsonb
    )
    where exists (select 1 from public.shopify_stock_queue);
  $job$
);

-- To stop it later:   select cron.unschedule('shopify-stock-sync');
-- To see it running:  select * from cron.job_run_details order by start_time desc limit 10;
