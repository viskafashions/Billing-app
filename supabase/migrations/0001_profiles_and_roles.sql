-- Step 1: user profiles with roles (owner / cashier) + Row Level Security

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  role text not null default 'cashier' check (role in ('owner', 'cashier')),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- Helper: is the current user an owner? (security definer avoids policy recursion)
create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles where id = auth.uid() and role = 'owner'
  );
$$;

-- Everyone logged in can read their own profile; owners can read all
drop policy if exists "read own profile" on public.profiles;
create policy "read own profile" on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_owner());

-- Only owners can change profiles (e.g. give someone a role)
drop policy if exists "owner updates profiles" on public.profiles;
create policy "owner updates profiles" on public.profiles
  for update to authenticated
  using (public.is_owner())
  with check (public.is_owner());

-- Auto-create a cashier profile whenever you add a user in Supabase
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (new.id, split_part(new.email, '@', 1), 'cashier');
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Make any users that already exist into cashiers (you will promote yourself to owner next)
insert into public.profiles (id, full_name, role)
select id, split_part(email, '@', 1), 'cashier' from auth.users
on conflict (id) do nothing;
