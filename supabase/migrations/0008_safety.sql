-- Step 8: safety fixes from the review.
-- Safe to run more than once.

-- ===== 1. Table rights: nobody can write straight to a table except where the app really needs it =====
-- Supabase gives every logged-in user full table rights by default and relies only on Row Level Security
-- to say no. We now also take the rights away, so two locks have to fail before anything leaks.
-- Bills, items, payments, stock, credit notes, ledger, purchases and orders change ONLY through the
-- database functions (which check who you are), never directly.
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate, references, trigger on all tables in schema public from authenticated;

-- The only direct writes the app makes (each is also limited to the owner by Row Level Security):
grant update on public.products, public.profiles, public.shop_settings to authenticated;
grant insert on public.gst_slab_rules to authenticated;
grant insert, update on public.suppliers to authenticated;

-- Tables created from now on start with no write rights for anon / logged-in users
alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate, references, trigger on tables from authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon;

-- ===== 2. Helper functions: not callable by logged-out visitors =====
revoke execute on function public.is_owner() from public, anon;
grant execute on function public.is_owner() to authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.ist_start(date) from public, anon;
revoke execute on function public.ist_day(timestamptz) from public, anon;
grant execute on function public.ist_start(date) to authenticated;
grant execute on function public.ist_day(timestamptz) to authenticated;

-- ===== 3. A cashier cannot refund money the customer never paid =====
-- Before: a return on a bill that was sold on credit (or COD not yet received) could pay out cash.
-- Now: for cashiers, a cash / UPI / card / store-credit refund may not be more than what the customer
-- really paid on that bill (cash, UPI, card, return slips, plus any credit part already paid back),
-- after earlier refunds. The unpaid part must be "adjusted against dues". The owner is not limited.
create or replace function public.check_refund_cap()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_paid bigint; v_credit bigint; v_adjusted bigint; v_bal bigint; v_credit_left bigint; v_prior bigint; v_cap bigint;
begin
  if old.total_paise = 0 and new.total_paise > 0
     and new.refund_mode in ('cash', 'upi', 'card', 'store_credit')
     and not public.is_owner() then
    select coalesce(sum(amount_paise) filter (where mode in ('cash', 'upi', 'card', 'credit_note')), 0),
           coalesce(sum(amount_paise) filter (where mode = 'credit'), 0)
      into v_paid, v_credit from public.payments where sale_id = new.sale_id;
    select coalesce(sum(total_paise), 0) into v_adjusted
      from public.credit_notes where sale_id = new.sale_id and refund_mode = 'adjust_dues';
    v_credit_left := greatest(v_credit - v_adjusted, 0);
    if v_credit_left > 0 and new.customer_id is not null then
      select coalesce(sum(amount_paise), 0) into v_bal from public.ledger_entries where customer_id = new.customer_id;
      v_paid := v_paid + (v_credit_left - least(v_credit_left, greatest(v_bal, 0)));
    end if;
    select coalesce(sum(total_paise), 0) into v_prior
      from public.credit_notes
     where sale_id = new.sale_id and id <> new.id and refund_mode in ('cash', 'upi', 'card', 'store_credit');
    v_cap := greatest(v_paid - v_prior, 0);
    if new.total_paise > v_cap then
      raise exception 'The customer has paid only Rs % that can be refunded on this bill. Adjust the rest against dues, or ask the owner to make this return.',
        to_char(v_cap / 100.0, 'FM9999990.00');
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.check_refund_cap() from public, anon, authenticated;

drop trigger if exists credit_notes_refund_cap on public.credit_notes;
create trigger credit_notes_refund_cap
  before update of total_paise on public.credit_notes
  for each row execute function public.check_refund_cap();

-- ===== 4. Optional limit on the discount a cashier can give =====
-- 100 = no limit (nothing changes until you set it). To allow cashiers at most 20% off a bill, run:
--   update public.shop_settings set cashier_max_discount_pct = 20 where id = 1;
alter table public.shop_settings
  add column if not exists cashier_max_discount_pct integer not null default 100
  check (cashier_max_discount_pct between 0 and 100);

create or replace function public.check_cashier_discount()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_pct integer;
begin
  if old.total_paise = 0 and new.total_paise > 0 and new.subtotal_paise > 0 and not public.is_owner() then
    select cashier_max_discount_pct into v_pct from public.shop_settings where id = 1;
    if coalesce(v_pct, 100) < 100
       and (new.item_discount_paise + new.bill_discount_paise)::numeric * 100 > v_pct * new.subtotal_paise::numeric then
      raise exception 'Discount is more than the % %% the owner allows for cashiers. Ask the owner to make this bill.', v_pct;
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.check_cashier_discount() from public, anon, authenticated;

drop trigger if exists sales_cashier_discount on public.sales;
create trigger sales_cashier_discount
  before update of total_paise on public.sales
  for each row execute function public.check_cashier_discount();
