-- Removes a leading apostrophe from SKUs and barcodes that were imported from a Shopify export.
-- Run ONCE in Supabase > SQL Editor. Safe to run again. It changes nothing else.
-- Step 1: see what will change (look at the count, then run step 2).
select count(*) as items_with_apostrophe from public.variants where sku like '''%' or barcode like '''%';

-- Step 2: fix them.
update public.variants
   set sku = ltrim(sku, ''''),
       barcode = ltrim(barcode, '''')
 where sku like '''%' or barcode like '''%';

-- Step 3: check, it must show 0.
select count(*) as still_with_apostrophe from public.variants where sku like '''%' or barcode like '''%';
