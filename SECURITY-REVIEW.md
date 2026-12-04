# Security review (Step 8)

Reviewed: every table, policy, grant and database function (migrations 0002 to 0007 and the Step 1 setup),
the browser code, and the project files. Cashier and logged-out behaviour is tested by
`supabase/tests/security_check.sql`, which you run yourself in Supabase.

## What was found

### HIGH
1. **Anyone could create their own login.** Supabase allows public sign-ups by default, and the database gives every
   new login a cashier profile. A stranger with your public key could sign up and read customers and bills and make
   bills. FIX (you, 1 minute): Supabase > Authentication > Sign In / Providers > turn OFF "Allow new users to sign up".
   Then Authentication > Users: remove anyone you do not know. (New staff: use "Add user" in the dashboard.)
2. **A cashier could refund money the customer never paid.** A return on a bill sold on credit (or COD not yet received)
   could pay out cash or UPI. FIXED in 0008: cashiers can refund only what the customer really paid on that bill; the
   unpaid part must be "adjusted against dues". The owner is not limited.

### MEDIUM
3. **Table rights were wider than needed.** Only Row Level Security stopped direct writes to bills, payments, stock.
   FIXED in 0008: write rights removed, so two locks must fail instead of one.
4. **No security headers.** FIXED: `public/_headers` (clickjacking, sniffing, HTTPS-only, and a Content-Security-Policy
   in "report only" mode: if the browser console shows no CSP warnings after deploy, ask me to switch it to enforcing).
5. **Cashier controls that are your decision (not changed):**
   - Discount: a cashier can give any discount. New optional limit in 0008 (off until you set it):
     `update public.shop_settings set cashier_max_discount_pct = 20 where id = 1;`
   - GST rate: a cashier can change a line's GST rate to any rate on your allowed list (needed for the unclear price zone).
     Every bill records who made it (created_by) so changes can be traced.
   - Recording a customer payment or "COD received" cannot be checked against real money. Compare with the cash drawer daily.
   - Returns by cashiers have no time limit.

### LOW
6. Free-text fields (notes, addresses) have no length limit. 7. The UPI ID in Settings is not checked for format
(owner-only field). 8. No two-step login for the owner. 9. `npm audit` could not be run here (no network): run it.

## Checked and fine
- Prices, costs, GST amounts and totals are worked out in the database, not trusted from the browser (except GST rate, above).
- Invoice numbers: per-year counter inside the same transaction as the bill: no gaps, no reuse, unique, max 16 characters.
- Saved bills cannot be edited or deleted from the app: only cancel (owner) or credit note.
- Cashiers cannot read purchase cost, sold-item cost, purchases, suppliers or any report.
- Every database function is security definer with a fixed search_path and checks you are logged in with a role.
- Every table has Row Level Security. No `service_role` key, no secrets in the code, `.env` files are git-ignored.
- No raw HTML is ever written to the page; CSV exports guard against spreadsheet formulas.
- Stock rows are locked while billing, so two cashiers cannot sell the last piece twice.

## Not tested here (be honest)
The SQL has never run against a real database from my side. That is why `security_check.sql` exists. Please run it.
