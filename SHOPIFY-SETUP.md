# Connect Shopify to the billing app

WHAT YOU GET
- A new Shopify order appears in Online orders within seconds, with the customer, address, items, shipping and a note.
  The pieces are held (reserved) so the shop cannot sell them. You invoice it from the order, as before.
- An order cancelled on Shopify is cancelled here (if it has no invoice yet), and the held stock is released.
- Stock changes made in the shop (a bill, a return, a stock adjustment, a new order) are sent to Shopify about a minute later,
  so the website shows the stock this app has: pieces in stock minus pieces held for orders.

WHAT IT DOES NOT DO (yet)
- Order edits and refunds made on Shopify are not copied. Handle them here too (credit note, cancel bill).
- Tracking numbers you enter here are not sent to Shopify. Fulfil the order on Shopify as you do today.
- New products and price changes are not copied. Add a product here with the SAME SKU as on Shopify.
- The first minute: if a shop sale and a website order happen in the same minute for the last piece, one can oversell. The
  Shopify page and the dashboard flag it ("not enough stock") so you can contact the customer.

BEFORE YOU START
- Every Shopify variant must have a SKU that is identical to the SKU in this app (capitals do not matter).
- In Shopify, "Track quantity" must be ON for each variant, and all stock must be at ONE location.
- The stock numbers in THIS app must be right. When you switch sync on, Shopify's numbers are replaced by this app's numbers.

-------------------------------------------------------------------------------
PART A. Shopify (about 15 minutes)

1. Open https://dev.shopify.com and sign in with the Shopify account that OWNS your store.
2. Create an app (name: "Shop Billing Sync").
3. In the app's Versions / Configuration:
   - App URL: https://shopify.dev/apps/default-app-home  (not embedded)
   - Access scopes (copy exactly):  read_orders,read_products,read_inventory,write_inventory,read_locations
   - Release the version.
4. Settings > Access requests > Protected customer data > Manage:
   choose "Customer data", give the reason "Fulfil orders and issue GST invoices", tick Name, Phone and Address (Email is optional),
   and save. Without this Shopify hides customer details and every order will fail with "phone / name / address is missing".
5. Install the app on your store (the app's Home page > Install).
6. Settings > copy the Client ID and the Client secret. Keep them private (never send them in chat, never put them in GitHub).

If later you see "shop_not_permitted": the app and the store are not in the same Shopify organization. Tell me exactly what the
page shows and I will add the other install method.

PART B. Supabase database
Run supabase/migrations/0009_shopify.sql in SQL Editor (once). It is safe to run again.

PART C. Put the two server functions on Supabase (needs Node installed, run in the project folder)
   npx supabase login
   npx supabase init              (answer "n" if it asks about VS Code / IntelliJ settings)
   npx supabase link --project-ref YOUR-PROJECT-REF
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"        <- prints a random SYNC secret; copy it
   npx supabase secrets set SHOPIFY_SHOP=your-store.myshopify.com SHOPIFY_CLIENT_ID=PASTE SHOPIFY_CLIENT_SECRET=PASTE SYNC_SECRET=PASTE-THE-RANDOM-TEXT
   npx supabase functions deploy shopify-webhook --no-verify-jwt
   npx supabase functions deploy shopify-sync --no-verify-jwt
- YOUR-PROJECT-REF is the part before .supabase.co in your Supabase address.
- "--no-verify-jwt" is intended: Shopify cannot send a Supabase login. The webhook function checks Shopify's signature, and
  shopify-sync checks that you are the signed-in owner (or that the request carries the SYNC secret).
- If the deploy complains about Docker, add  --use-api  to the deploy commands.
- The Client secret and SYNC secret are stored by Supabase, not in your code. Add this line to .gitignore:  supabase/.temp

PART D. Turn it on (in the app: Shopify page, owner only)
1. Press "1. Check connection". It must show your shop name, "All needed permissions are present" and a location.
   (More than one location? Set the right one: update public.shopify_settings set location_id = 'gid://shopify/Location/...' where id = 1; )
2. Press "2. Match products by SKU". Read the lists: products that are in one place but not the other. Fix SKUs until you are happy.
3. Press "3. Register order webhooks".
4. Run supabase/tools/shopify_cron.sql in SQL Editor (after putting in your project ref and SYNC secret). This sends stock every minute.
5. Check the stock numbers in this app. Then press "Switch stock sync ON", then "4. Send all stock to Shopify now".

PART E. Test it (use one cheap dummy product that exists in both places)
1. Place an order on your website (bogus gateway, Cash on Delivery, or a 100% discount code).
   Within a minute it shows in Online orders with "Shopify #1001" under the order number, and the stock shows "1 reserved".
2. Open the order > Invoice. The blue box shows "The customer pays ₹X on Shopify. This invoice: ₹Y". Make the totals match.
3. Sell the same dummy product at the counter. In about a minute Shopify's stock for it goes down.
4. Cancel a second test order on Shopify: it is cancelled here and the stock is released.
5. Look at the Shopify page: every message has a green "ok".

TROUBLESHOOTING
- "Failed to send a request to the Edge Function": shopify-sync is not deployed yet (Part C).
- "Shopify refused the token request": wrong Client ID / secret, or the app is not installed, or shop_not_permitted (see Part A).
- Orders never arrive: press "3. Register order webhooks"; check SHOPIFY_CLIENT_SECRET is the app's secret (a wrong one makes every
  delivery fail the signature check; Supabase > Edge Functions > shopify-webhook > Logs shows "Bad signature").
- Order shows as error "SKU not found": fix the SKU in this app (or Shopify), press Match, then "Fix and retry" on that message.
- Error "phone / name / address is missing" on every order: Part A step 4 (Protected customer data).
- Error "state not recognised": use "Fix and retry" and pick the state.
- Stock not changing on Shopify: sync must be ON; the product must be matched and "Track quantity" ON; check "Waiting to send" on the Shopify page.
- Totals differ on the invoice: Shopify prices may exclude tax, or a shipping discount was given. Adjust the bill discount to what the customer paid.

-------------------------------------------------------------------------------
PAST ORDERS (optional, read-only history)
Copies ALL your old Shopify orders into the app so you can look up what a customer bought before.
They do not change stock, bills, GST or reports.
1. To get orders older than 60 days, add the permission  read_all_orders  to the app's scopes in the Shopify Dev Dashboard
   (your "Read all orders" access request must show "Access granted"), release a new version and approve it on the store
   (open the app's Home page > Install / update).
2. Run supabase/migrations/0010_shopify_history.sql in the Supabase SQL Editor.
3. Redeploy:  npx supabase functions deploy shopify-sync --no-verify-jwt --use-api
4. In the app: Shopify > "Past Shopify orders" > "Copy all past orders from Shopify". Keep the page open until it says Done.
   Safe to press again: orders are not doubled.
5. Search by order number, customer name or phone on the same page. Only the owner can see this page.
