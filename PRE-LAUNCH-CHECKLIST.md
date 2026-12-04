# Pre-launch checklist
Tick each line. Do not take real bills until every line is done.

## Database (Supabase)
- [ ] Migrations 0001 to 0008 have all been run, in order, once each.
- [ ] Authentication: "Allow new users to sign up" is OFF.
- [ ] Authentication > Users: only you and your staff are listed.
- [ ] `supabase/tests/security_check.sql` run: every line PASS (no FAIL or CHECK).
- [ ] You have one owner login and at least one cashier login (cashier tested: no Reports, Purchases or Settings in the menu).
- [ ] Strong, unique password on: Supabase, GitHub, Cloudflare, the owner login. Two-step login ON for Supabase, GitHub and Cloudflare.

## Shop details (Settings)
- [ ] Shop name, address, phone, state, GSTIN (or composition scheme), UPI ID, invoice footer.
- [ ] GST rates allowed list and the garment slab rule are correct. Shipping GST option confirmed with your accountant.
- [ ] Optional: cashier discount limit set (`cashier_max_discount_pct`).

## Live site tests (do these on the real .pages.dev address, with dummy products)
- [ ] Log in on the shop computer AND on a phone.
- [ ] Add 3 dummy products (import the Excel template). Print labels; scan a barcode with your scanner into the Billing box.
- [ ] Make a cash bill, a UPI bill (QR shows), a bill on credit, and a bill with a discount. Print each on your real printer (A4 and thermal).
- [ ] Do a return with cash refund. Try a cash refund on the credit bill as a cashier: it must be refused.
- [ ] Make an online order, invoice it, mark shipped, mark COD received.
- [ ] Reports: sales, GST, stock value, profit match what you expect. CSV opens in Excel.
- [ ] Take a backup. Unzip it and open sales.csv.
- [ ] Dashboard figures match the Bills page. Cash in hand matches what you counted.
- [ ] Browser console on the live site shows no "Content Security Policy" warnings (then tell me, and I will make the rule strict).
- [ ] Ask your accountant to look at one printed invoice and the GST summary.

## Go live
- [ ] Take a backup (Reports > Backup) of the test data, in case you want to look at it later.
- [ ] Run `supabase/tools/reset_before_launch.sql` (read the top of the file first). Set wipe_catalogue to true if you used dummy products.
- [ ] Import your real products with real SKUs and opening stock (or add them one by one).
- [ ] Count the cash in the drawer; first real bill should be invoice S2627-000001 (or your year).

## After launch
- [ ] Take a backup every week and keep a copy off the computer (Google Drive or pen drive). The dashboard reminds you after 7 days.
- [ ] Check cash in hand on the Dashboard against the drawer every evening.
- [ ] Look at Authentication > Users once a month.
- [ ] Supabase free projects can pause when nobody uses them for about a week and have no restore you can click: your weekly backup is your safety net. Check your plan page.
