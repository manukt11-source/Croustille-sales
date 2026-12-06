-- ============================================================================
-- Croustille Accounting & Daily Log — Supabase PostgreSQL Schema & RLS
-- Run this entire script in your Supabase Dashboard -> SQL Editor -> New Query
-- ============================================================================

-- 1. User Profiles & Role/Approval Status
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique not null,
  display_name text not null,
  role text not null default 'viewer' check (role in ('admin', 'viewer')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  note text not null default '',
  created_at timestamptz not null default now()
);

-- 2. Business Settings & Opening Balances (single row id = 1)
create table if not exists public.croustille_settings (
  id integer primary key default 1 check (id = 1),
  cafe_name text not null default 'Croustille',
  currency text not null default 'INR',
  opening_cash numeric(12,2) not null default 0,
  opening_bank numeric(12,2) not null default 0,
  updated_at timestamptz not null default now()
);

insert into public.croustille_settings (id, cafe_name, currency, opening_cash, opening_bank)
values (1, 'Croustille', 'INR', 0, 0)
on conflict (id) do nothing;

-- 3. Transactions (Daily Sales, Cash Expenses, Account Expenses, Cash->Account)
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  tx_date date not null,
  kind text not null check (kind in ('sale', 'cash_expense', 'cash_to_bank', 'bank_expense', 'adjustment')),
  cash_amount numeric(12,2) not null default 0,
  bank_amount numeric(12,2) not null default 0,
  bank_method text not null default '',
  category text not null default '',
  note text not null default '',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_transactions_date on public.transactions (tx_date desc, created_at desc);

-- 4. Automatically create a profile on signup.
--    manukt11@gmail.com is automatically approved as Admin.
--    All other users start as pending View-Only until Admin approves them.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_is_primary_admin boolean;
begin
  v_email := lower(trim(coalesce(new.email, '')));
  v_is_primary_admin := (v_email = 'manukt11@gmail.com');

  insert into public.profiles (id, email, display_name, role, status, note)
  values (
    new.id,
    v_email,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), v_email),
    case when v_is_primary_admin then 'admin' else 'viewer' end,
    case when v_is_primary_admin then 'approved' else 'pending' end,
    coalesce(trim(new.raw_user_meta_data ->> 'note'), case when v_is_primary_admin then 'Primary Admin' else '' end)
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 5. Security Helper Functions for RLS
create or replace function public.is_approved_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'approved'
  );
$$;

-- 6. Enable Row Level Security (RLS)
alter table public.profiles enable row level security;
alter table public.croustille_settings enable row level security;
alter table public.transactions enable row level security;

-- Profiles policies
drop policy if exists "Users read own profile or admin reads all" on public.profiles;
create policy "Users read own profile or admin reads all"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id or public.is_admin());

drop policy if exists "Only admin updates profiles" on public.profiles;
create policy "Only admin updates profiles"
  on public.profiles for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Only admin deletes other profiles" on public.profiles;
create policy "Only admin deletes other profiles"
  on public.profiles for delete
  to authenticated
  using (public.is_admin() and id <> auth.uid());

-- Settings policies
drop policy if exists "Approved users read settings" on public.croustille_settings;
create policy "Approved users read settings"
  on public.croustille_settings for select
  to authenticated
  using (public.is_approved_user());

drop policy if exists "Only admin modifies settings" on public.croustille_settings;
create policy "Only admin modifies settings"
  on public.croustille_settings for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Transactions policies
drop policy if exists "Approved users read transactions" on public.transactions;
create policy "Approved users read transactions"
  on public.transactions for select
  to authenticated
  using (public.is_approved_user());

drop policy if exists "Only admin inserts transactions" on public.transactions;
create policy "Only admin inserts transactions"
  on public.transactions for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Only admin updates transactions" on public.transactions;
create policy "Only admin updates transactions"
  on public.transactions for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Only admin deletes transactions" on public.transactions;
create policy "Only admin deletes transactions"
  on public.transactions for delete
  to authenticated
  using (public.is_admin());

-- 7. Grant only the table operations used by the app.
--    RLS policies above still control which authenticated users can read or write rows.
grant usage on schema public to authenticated;

revoke all privileges on table public.profiles, public.croustille_settings, public.transactions from anon;
revoke references, trigger, truncate on table public.profiles, public.croustille_settings, public.transactions from authenticated;

grant select, update, delete on public.profiles to authenticated;
grant select, insert, update on public.croustille_settings to authenticated;
grant select, insert, update, delete on public.transactions to authenticated;
