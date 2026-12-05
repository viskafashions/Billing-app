# Services and editable prices

OWNER
1. Run supabase/migrations/0014_services.sql in the Supabase SQL Editor (once; safe to run again).
2. Open Services (left menu, owner only). Tap a suggested name or type your own, enter the PRICE, optionally your own cost,
   check the GST % and SAC code, press Add service. Edit a service any time. Untick "Show on the billing screen" to hide it.
3. The GST 5% and SAC 9988 filled in are only a starting point. Ask your accountant what applies to your work.

BILLING
- Services appear as buttons under the scan box (and in the search). Tap one to add it to the bill.
- The Price box on every service line can be changed for that customer. Leave it empty to use the list price.
  The bill remembers the price you charged. The list price shows under it in orange when changed.
- Products: only the OWNER can change the price. Cashiers use the discount box (the discount limit still applies).
- Services have no stock. They are not shown on the Products, Purchases, Dashboard low-stock or Shopify screens.
- Services appear in the Reports like any other item.

SERVICE SEARCH AND "OTHER" (added later)
- Billing has a separate box for services: click it to see the whole list, type to narrow it (blouse, lehenga...), use the arrow
  keys and Enter, or click. The first choice that matches is picked when you press Enter.
- The last choice is always "Other". If you typed text, it is used as the name ("Other: saree tassels"). The line then has a name box
  and you MUST type the price. One "Other" line per bill: put two jobs in one line if needed.
- Run supabase/migrations/0015_other_service.sql (after 0014). On the Services page the "Other service" row lets you change only its GST % and SAC code.

## Other item (things without a SKU, like fabric)

For small things you sell that are not in your product list (fabric, buttons, laces):

1. On the Billing page, type the name in the item search, for example `cotton fabric`.
2. The last row in the list says **Other item: "cotton fabric" (no SKU)**. Click it.
3. Type the price on the line (and change the GST % if needed). It uses no stock.
4. You can add several of these on one bill.

Fabric by the metre: quantity must be a whole number, so write the length in the name (`Cotton fabric 2.5 m`), keep quantity 1 and type the total price.
Check the GST rate for fabric with your accountant; the default is 5% and you can change it on the line.

Run `0016_other_item.sql` once (after 0014 and 0015).
