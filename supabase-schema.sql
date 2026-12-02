-- =====================================================================
-- VALTERRA CAPITAL | MASTER PRODUCTION DATABASE INITIALIZER & PROMPT
-- =====================================================================
-- Purpose: Complete, idempotent setup for the Valterra Capital wealth
-- management platform on Supabase (PostgreSQL 15+).
--
-- Instructions:
-- 1. Log in to your Supabase Dashboard: https://supabase.com/dashboard
-- 2. Select your project -> Click "SQL Editor" in the left navigation
-- 3. Click "New query", paste this entire script, and click "RUN" (▶)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. EXTENSIONS
-- ---------------------------------------------------------------------
create extension if not exists "uuid-ossp";
create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- 2. USER PROFILES TABLE (Linked to auth.users)
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  email text,
  phone text default '',
  country text default 'United States',
  balance numeric(15, 2) default 0.00,
  liquid_usd numeric(15, 2) default 0.00,
  gold_balance_grams numeric(12, 4) default 0.0000,
  profit_val numeric(15, 2) default 0.00,
  total_deposit numeric(15, 2) default 0.00,
  total_withdrawn numeric(15, 2) default 0.00,
  tier text default 'Standard Investor',
  selected_plan text default 'Standard Investor',
  referral_code text unique,
  referred_by text,
  is_admin boolean default false,
  is_verified boolean default true,
  verification_status text default 'verified',
  status text default 'active',
  created_at timestamptz default timezone('utc'::text, now()) not null,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

-- Idempotent column additions for existing live databases
alter table public.profiles add column if not exists full_name text;
alter table public.profiles add column if not exists email text;
alter table public.profiles add column if not exists phone text default '';
alter table public.profiles add column if not exists country text default 'United States';
alter table public.profiles add column if not exists balance numeric(15, 2) default 0.00;
alter table public.profiles add column if not exists liquid_usd numeric(15, 2) default 0.00;
alter table public.profiles add column if not exists gold_balance_grams numeric(12, 4) default 0.0000;
alter table public.profiles add column if not exists profit_val numeric(15, 2) default 0.00;
alter table public.profiles add column if not exists total_deposit numeric(15, 2) default 0.00;
alter table public.profiles add column if not exists total_withdrawn numeric(15, 2) default 0.00;
alter table public.profiles add column if not exists tier text default 'Standard Investor';
alter table public.profiles add column if not exists selected_plan text default 'Standard Investor';
alter table public.profiles add column if not exists referral_code text;
alter table public.profiles add column if not exists referred_by text;
alter table public.profiles add column if not exists is_admin boolean default false;
alter table public.profiles add column if not exists is_verified boolean default true;
alter table public.profiles add column if not exists verification_status text default 'verified';
alter table public.profiles add column if not exists status text default 'active';
alter table public.profiles add column if not exists created_at timestamptz default timezone('utc'::text, now());
alter table public.profiles add column if not exists updated_at timestamptz default timezone('utc'::text, now());

-- Indexes for lightning-fast profile lookups
create index if not exists idx_profiles_email on public.profiles(email);
create index if not exists idx_profiles_referral_code on public.profiles(referral_code);
create index if not exists idx_profiles_is_admin on public.profiles(is_admin);

-- ---------------------------------------------------------------------
-- 3. ADMIN STATUS HELPER FUNCTION (Prevents RLS Recursion)
-- ---------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
  select coalesce(
    (select is_admin from public.profiles where id = (select auth.uid())),
    false
  );
$$;

revoke execute on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated, anon, service_role;

-- ---------------------------------------------------------------------
-- 4. INVESTMENTS & CONTRACTS TABLE
-- ---------------------------------------------------------------------
create table if not exists public.investments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade not null,
  plan_name text not null,
  deposit_amount numeric(15, 2) not null default 1000.00,
  amount numeric(15, 2) not null default 1000.00,
  daily_profit_rate numeric(5, 2) not null default 0.10,
  daily_rate numeric(5, 2) not null default 0.10,
  daily_profit numeric(15, 2) default 100.00,
  duration_days int default 7,
  accrued_profit numeric(15, 2) default 0.00,
  status text default 'active',
  funding_method text default 'crypto',
  tx_hash text,
  started_at timestamptz default timezone('utc'::text, now()) not null,
  ends_at timestamptz default timezone('utc'::text, now() + interval '7 days'),
  last_profit_at timestamptz default timezone('utc'::text, now()) not null,
  created_at timestamptz default timezone('utc'::text, now()) not null
);

-- Idempotent column additions for investments
alter table public.investments add column if not exists amount numeric(15, 2) default 1000.00;
alter table public.investments add column if not exists daily_rate numeric(5, 2) default 0.10;
alter table public.investments add column if not exists daily_profit numeric(15, 2) default 100.00;
alter table public.investments add column if not exists funding_method text default 'crypto';
alter table public.investments add column if not exists tx_hash text;
alter table public.investments add column if not exists created_at timestamptz default timezone('utc'::text, now());

create index if not exists idx_investments_user_id on public.investments(user_id);
create index if not exists idx_investments_status on public.investments(status);

-- ---------------------------------------------------------------------
-- 5. DEDICATED INBOUND DEPOSITS TABLE
-- ---------------------------------------------------------------------
create table if not exists public.deposits (
  id uuid primary key default gen_random_uuid(),
  deposit_ref text unique,
  user_id uuid references public.profiles(id) on delete cascade not null,
  user_name text,
  user_email text,
  coin text default 'BTC',
  coin_amount text,
  usd_amount numeric(15, 2) not null check (usd_amount > 0),
  network text default 'Bitcoin Network',
  tx_hash text,
  plan_name text default 'Standard Investor',
  funding_method text default 'crypto',
  status text default 'Pending',
  created_at timestamptz default timezone('utc'::text, now()) not null,
  settled_at timestamptz
);

create index if not exists idx_deposits_user_id on public.deposits(user_id);
create index if not exists idx_deposits_status on public.deposits(status);
create index if not exists idx_deposits_deposit_ref on public.deposits(deposit_ref);

-- ---------------------------------------------------------------------
-- 6. DEDICATED CLIENT WITHDRAWALS TABLE
-- ---------------------------------------------------------------------
create table if not exists public.withdrawals (
  id uuid primary key default gen_random_uuid(),
  withdrawal_ref text unique,
  user_id uuid references public.profiles(id) on delete cascade not null,
  user_name text,
  user_email text,
  coin text default 'USDT',
  coin_amount text,
  usd_amount numeric(15, 2) not null check (usd_amount > 0),
  network text default 'TRC-20',
  dest_address text,
  destination text,
  status text default 'Pending',
  created_at timestamptz default timezone('utc'::text, now()) not null,
  settled_at timestamptz
);

create index if not exists idx_withdrawals_user_id on public.withdrawals(user_id);
create index if not exists idx_withdrawals_status on public.withdrawals(status);
create index if not exists idx_withdrawals_ref on public.withdrawals(withdrawal_ref);

-- ---------------------------------------------------------------------
-- 7. GENERAL FINANCIAL TRANSACTIONS LEDGER TABLE
-- ---------------------------------------------------------------------
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade not null,
  type text not null,
  category text default 'general',
  amount numeric(15, 2) not null,
  currency text not null default 'USD',
  status text default 'pending',
  tx_hash text,
  wallet_address text,
  plan_name text,
  notes text,
  created_at timestamptz default timezone('utc'::text, now()) not null,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

-- Idempotent column additions for transactions
alter table public.transactions add column if not exists category text default 'general';
alter table public.transactions add column if not exists plan_name text;

create index if not exists idx_transactions_user_id on public.transactions(user_id);
create index if not exists idx_transactions_status on public.transactions(status);
create index if not exists idx_transactions_type on public.transactions(type);

-- ---------------------------------------------------------------------
-- 8. SYSTEM DEPOSIT WALLETS TABLE (Admin Configurable Deposit Rails)
-- ---------------------------------------------------------------------
create table if not exists public.system_wallets (
  id uuid primary key default gen_random_uuid(),
  symbol text unique not null,
  name text not null,
  network text not null,
  address text not null,
  qr_image_url text,
  is_active boolean default true,
  updated_at timestamptz default timezone('utc'::text, now()) not null
);

-- Seed / Update official company deposit rails
insert into public.system_wallets (symbol, name, network, address, is_active) values
  ('BTC', 'Bitcoin', 'Bitcoin Network (Native SegWit)', 'bc1qys6e5mlw74auurpap72kmumdf0d9y24geqmc44', true),
  ('ETH', 'Ethereum', 'ERC-20 (Ethereum Mainnet)', '0xe76d607f3Df287A5Fdf634a85eA2163e093Ed736', true),
  ('USDT', 'Tether USD', 'TRC-20 (Tron Network)', 'TGYZSqPg3tXv43bf92r31Q5RdBaRQvH5xp', true),
  ('SOL', 'Solana', 'Solana Network', '2EownSSVs', true)
on conflict (symbol) do update set
  name = excluded.name,
  network = excluded.network,
  address = excluded.address,
  is_active = excluded.is_active,
  updated_at = timezone('utc'::text, now());

-- ---------------------------------------------------------------------
-- 8B. PENDING ACTION QUEUE TABLE & RESET PROCEDURES
-- ---------------------------------------------------------------------
create table if not exists public.pending_action_queue (
  id text primary key,
  item_type text not null check (item_type in ('deposit', 'withdrawal', 'investment', 'verification')),
  user_id text,
  user_name text not null default 'Valterra Investor',
  user_email text not null default '',
  amount numeric(15, 2) not null default 0.00,
  coin text default 'USDT',
  coin_amount text,
  network text default 'TRC-20',
  tx_hash text,
  dest_address text,
  plan_name text,
  status text not null default 'Pending' check (status in ('Pending', 'Completed', 'Rejected')),
  notes text default '',
  created_at timestamptz default timezone('utc'::text, now()) not null,
  settled_at timestamptz
);

-- Idempotent column additions for live schema updates
alter table public.pending_action_queue add column if not exists item_type text default 'deposit';
alter table public.pending_action_queue add column if not exists user_id text;
alter table public.pending_action_queue add column if not exists user_name text default 'Valterra Investor';
alter table public.pending_action_queue add column if not exists user_email text default '';
alter table public.pending_action_queue add column if not exists amount numeric(15, 2) default 0.00;
alter table public.pending_action_queue add column if not exists coin text default 'USDT';
alter table public.pending_action_queue add column if not exists coin_amount text;
alter table public.pending_action_queue add column if not exists network text default 'TRC-20';
alter table public.pending_action_queue add column if not exists tx_hash text;
alter table public.pending_action_queue add column if not exists dest_address text;
alter table public.pending_action_queue add column if not exists plan_name text;
alter table public.pending_action_queue add column if not exists status text default 'Pending';
alter table public.pending_action_queue add column if not exists notes text default '';
alter table public.pending_action_queue add column if not exists created_at timestamptz default timezone('utc'::text, now());
alter table public.pending_action_queue add column if not exists settled_at timestamptz;

-- High-performance indexes
create index if not exists idx_pending_queue_status on public.pending_action_queue(status);
create index if not exists idx_pending_queue_type on public.pending_action_queue(item_type);
create index if not exists idx_pending_queue_user_email on public.pending_action_queue(user_email);
create index if not exists idx_pending_queue_created on public.pending_action_queue(created_at desc);

-- Enable Row Level Security & Column Resilience
alter table public.pending_action_queue alter column id type text;
alter table public.pending_action_queue add column if not exists user_name text;
alter table public.pending_action_queue add column if not exists user_email text;
alter table public.pending_action_queue alter column coin_amount type text;
alter table public.pending_action_queue enable row level security;

-- Grant execution permissions on is_admin to prevent 401 permission denied errors
grant execute on function public.is_admin() to anon, authenticated, service_role;
grant select, insert, update, delete on public.pending_action_queue to anon, authenticated, service_role;

-- Drop existing policies idempotently before re-creating
drop policy if exists "Admins full control on pending queue" on public.pending_action_queue;
drop policy if exists "Authenticated users read own queue items" on public.pending_action_queue;
drop policy if exists "Authenticated users submit queue items" on public.pending_action_queue;
drop policy if exists "Allow queue select" on public.pending_action_queue;
drop policy if exists "Allow queue insert" on public.pending_action_queue;
drop policy if exists "Allow queue update" on public.pending_action_queue;
drop policy if exists "Allow queue delete" on public.pending_action_queue;

-- RLS: Permissive queue submission and retrieval for desks & clients
create policy "Allow queue select" on public.pending_action_queue for select to anon, authenticated, service_role using (true);
create policy "Allow queue insert" on public.pending_action_queue for insert to anon, authenticated, service_role with check (true);
create policy "Allow queue update" on public.pending_action_queue for update to anon, authenticated, service_role using (true) with check (true);
create policy "Allow queue delete" on public.pending_action_queue for delete to anon, authenticated, service_role using (true);

-- Stored procedure to reset the pending action queue
create or replace function public.reset_pending_action_queue()
returns json
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
begin
  -- Clear all records in the queue table
  truncate table public.pending_action_queue;

  -- Insert clean initial seed queue actions for demonstration & platform readiness
  insert into public.pending_action_queue (
    id, item_type, user_id, user_name, user_email, amount, coin, coin_amount, network, tx_hash, plan_name, status, created_at
  ) values
    ('DEP-1042', 'deposit', 'USR-8829-CH', 'Marcus Aurelius', 'marcus.aurelius@rome.it', 5000.00, 'BTC', '0.075 BTC', 'Bitcoin Network', '0x9a8b7c6d5e4f3a2b1c0d', 'Gold Plan (18% Daily)', 'Pending', now() - interval '2 hours'),
    ('WD-9041', 'withdrawal', 'USR-8829-CH', 'Marcus Aurelius', 'marcus.aurelius@rome.it', 1250.00, 'USDT', '1,250 USDT', 'TRC-20', null, null, 'Pending', now() - interval '1 hour'),
    ('DEP-5509', 'deposit', 'USR-7712-CH', 'Sophia Chen', 'sophia.chen@zurichfamily.ch', 10000.00, 'ETH', '3.85 ETH', 'ERC-20', '0x4f3e2d1c0b9a8f7e6d5c', 'Diamond Plan (20% Daily)', 'Pending', now() - interval '30 minutes');

  return json_build_object(
    'success', true,
    'message', 'Pending Action Queue successfully reset and seeded with 3 operational records.',
    'count', 3
  );
end;
$$;

revoke execute on function public.reset_pending_action_queue() from public;
grant execute on function public.reset_pending_action_queue() to authenticated, anon, service_role;

-- ---------------------------------------------------------------------
-- 9. USER SIGNUP TRIGGER (Automatic Profile Creation & Referral Provisioning)
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
declare
  ref_code text;
  plan_choice text;
  user_full_name text;
  user_phone text;
  user_country text;
  loop_count int := 0;
begin
  -- 1. Extract metadata from signup payload safely
  user_full_name := coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1), 'Valterra Investor');
  user_phone := coalesce(new.raw_user_meta_data->>'phone', '');
  user_country := coalesce(new.raw_user_meta_data->>'country', 'United States');
  plan_choice := coalesce(new.raw_user_meta_data->>'selected_plan', new.raw_user_meta_data->>'tier', 'Standard Investor');

  -- 2. Generate unique 8-character uppercase referral code
  loop
    ref_code := upper(substring(md5(new.id::text || clock_timestamp()::text || loop_count::text) from 1 for 8));
    exit when not exists (select 1 from public.profiles where referral_code = ref_code);
    loop_count := loop_count + 1;
    exit when loop_count > 10;
  end loop;

  -- 3. Upsert into public.profiles
  insert into public.profiles (
    id,
    full_name,
    email,
    phone,
    country,
    selected_plan,
    tier,
    referral_code,
    referred_by,
    balance,
    liquid_usd,
    profit_val,
    status,
    is_verified,
    verification_status,
    is_admin,
    created_at,
    updated_at
  ) values (
    new.id,
    user_full_name,
    new.email,
    user_phone,
    user_country,
    plan_choice,
    plan_choice,
    ref_code,
    new.raw_user_meta_data->>'referred_by',
    0.00,
    0.00,
    0.00,
    case when lower(new.email) in ('info@valterracapitals.com', 'admin@valterracapitals.com', 'admin@valterra.capital') or coalesce((new.raw_user_meta_data->>'is_verified')::boolean, false) then 'active' else 'pending' end,
    case when lower(new.email) in ('info@valterracapitals.com', 'admin@valterracapitals.com', 'admin@valterra.capital') then true else coalesce((new.raw_user_meta_data->>'is_verified')::boolean, false) end,
    case when lower(new.email) in ('info@valterracapitals.com', 'admin@valterracapitals.com', 'admin@valterra.capital') then 'verified' else coalesce(new.raw_user_meta_data->>'verification_status', 'pending') end,
    case when lower(new.email) in ('info@valterracapitals.com', 'admin@valterracapitals.com', 'admin@valterra.capital') then true else false end,
    timezone('utc'::text, now()),
    timezone('utc'::text, now())
  )
  on conflict (id) do update set
    full_name = coalesce(excluded.full_name, public.profiles.full_name),
    phone = coalesce(nullif(excluded.phone, ''), public.profiles.phone),
    country = coalesce(excluded.country, public.profiles.country),
    selected_plan = coalesce(excluded.selected_plan, public.profiles.selected_plan),
    tier = coalesce(excluded.tier, public.profiles.tier),
    updated_at = timezone('utc'::text, now());

  return new;
exception
  when others then
    -- Fail-safe: prevent any unexpected error in trigger from blocking registration
    return new;
end;
$$;

-- Drop legacy triggers to prevent duplicate executions
drop trigger if exists on_auth_user_created on auth.users;
drop trigger if exists on_auth_user_created_trigger on auth.users;
drop trigger if exists handle_new_user_trigger on auth.users;
drop trigger if exists tr_handle_new_user on auth.users;
drop trigger if exists create_profile_on_signup on auth.users;

-- Bind canonical trigger to auth.users
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Synchronize Supabase Auth email confirmations directly into public.profiles
create or replace function public.handle_auth_user_confirmed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
begin
  if old.email_confirmed_at is null
     and new.email_confirmed_at is not null
     and coalesce((new.raw_user_meta_data->>'email_confirm_bypassed')::boolean, false) = false
     and coalesce(new.raw_user_meta_data->>'manual_verification_override', '') <> 'pending' then
    update public.profiles
    set
      is_verified = true,
      verification_status = 'verified',
      status = case
        when lower(coalesce(status, '')) in ('', 'pending', 'pending review') then 'active'
        else status
      end,
      updated_at = timezone('utc'::text, now())
    where id = new.id
      and (
        coalesce(is_verified, false) = false
        or lower(coalesce(verification_status, 'pending')) = 'pending'
        or lower(coalesce(status, '')) in ('', 'pending', 'pending review')
      );
  end if;
  return new;
exception
  when others then
    return new;
end;
$$;

revoke all on function public.handle_auth_user_confirmed() from public, anon, authenticated;

drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed
  after update of email_confirmed_at on auth.users
  for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function public.handle_auth_user_confirmed();

-- ---------------------------------------------------------------------
-- 10. ATOMIC ADMIN RPC PROCEDURES
-- ---------------------------------------------------------------------

-- 10.1 Approve Inbound Deposit (Credits user balance & activates contract)
create or replace function public.admin_approve_deposit(p_deposit_id uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
declare
  dep record;
  user_rec record;
  rate numeric(5, 2) := 0.10;
  p_name text;
begin
  if not public.is_admin() then
    raise exception 'Access Denied: Only administrators can approve deposits.';
  end if;

  select * into dep from public.deposits where id = p_deposit_id;
  if not found then
    raise exception 'Deposit not found with ID: %', p_deposit_id;
  end if;

  if dep.status = 'Completed' then
    return json_build_object('success', true, 'message', 'Deposit already approved.');
  end if;

  -- Determine daily profit rate based on plan
  p_name := lower(coalesce(dep.plan_name, 'standard'));
  if p_name like '%silver%' then rate := 0.15;
  elsif p_name like '%gold%' then rate := 0.18;
  elsif p_name like '%diamond%' then rate := 0.20;
  elsif p_name like '%btc%' or p_name like '%bitcoin%' then rate := 0.14;
  elsif p_name like '%eth%' or p_name like '%ethereum%' then rate := 0.12;
  elsif p_name like '%bullion%' then rate := 0.08;
  else rate := 0.10;
  end if;

  -- 1. Mark deposit completed
  update public.deposits set
    status = 'Completed',
    settled_at = timezone('utc'::text, now())
  where id = p_deposit_id;

  -- 2. Credit user profile balance and total deposits
  update public.profiles set
    balance = balance + dep.usd_amount,
    liquid_usd = liquid_usd + dep.usd_amount,
    total_deposit = total_deposit + dep.usd_amount,
    tier = coalesce(dep.plan_name, tier),
    selected_plan = coalesce(dep.plan_name, selected_plan),
    updated_at = timezone('utc'::text, now())
  where id = dep.user_id;

  -- 3. Create active investment contract
  insert into public.investments (
    user_id,
    plan_name,
    deposit_amount,
    amount,
    daily_profit_rate,
    daily_rate,
    daily_profit,
    status,
    funding_method,
    tx_hash,
    started_at
  ) values (
    dep.user_id,
    coalesce(dep.plan_name, 'Investment Plan'),
    dep.usd_amount,
    dep.usd_amount,
    rate,
    rate,
    round(dep.usd_amount * rate, 2),
    'active',
    dep.funding_method,
    dep.tx_hash,
    timezone('utc'::text, now())
  );

  -- 4. Record in general ledger transactions
  insert into public.transactions (
    user_id,
    type,
    category,
    amount,
    currency,
    status,
    tx_hash,
    plan_name,
    notes
  ) values (
    dep.user_id,
    'deposit',
    'deposit',
    dep.usd_amount,
    coalesce(dep.coin, 'USD'),
    'completed',
    dep.tx_hash,
    dep.plan_name,
    'Settled via Admin Verification Protocol'
  );

  return json_build_object(
    'success', true,
    'deposit_id', p_deposit_id,
    'credited_amount', dep.usd_amount,
    'user_id', dep.user_id
  );
end;
$$;

-- 10.2 Approve Outbound Withdrawal (Deducts balance & settles transaction)
create or replace function public.admin_approve_withdrawal(p_withdrawal_id uuid)
returns json
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
declare
  wd record;
begin
  if not public.is_admin() then
    raise exception 'Access Denied: Only administrators can approve withdrawals.';
  end if;

  select * into wd from public.withdrawals where id = p_withdrawal_id;
  if not found then
    raise exception 'Withdrawal not found with ID: %', p_withdrawal_id;
  end if;

  if wd.status = 'Completed' then
    return json_build_object('success', true, 'message', 'Withdrawal already completed.');
  end if;

  -- 1. Mark withdrawal as Completed
  update public.withdrawals set
    status = 'Completed',
    settled_at = timezone('utc'::text, now())
  where id = p_withdrawal_id;

  -- 2. Deduct from user balance and record total withdrawn
  update public.profiles set
    balance = greatest(0.00, balance - wd.usd_amount),
    liquid_usd = greatest(0.00, liquid_usd - wd.usd_amount),
    total_withdrawn = total_withdrawn + wd.usd_amount,
    updated_at = timezone('utc'::text, now())
  where id = wd.user_id;

  -- 3. Record in general ledger transactions
  insert into public.transactions (
    user_id,
    type,
    category,
    amount,
    currency,
    status,
    wallet_address,
    notes
  ) values (
    wd.user_id,
    'withdrawal',
    'withdraw',
    wd.usd_amount,
    coalesce(wd.coin, 'USDT'),
    'completed',
    coalesce(wd.dest_address, wd.destination),
    'Dispatched via Swiss Institutional Vault Clearing Rail'
  );

  return json_build_object(
    'success', true,
    'withdrawal_id', p_withdrawal_id,
    'deducted_amount', wd.usd_amount,
    'user_id', wd.user_id
  );
end;
$$;

-- 10.3 Adjust User Balances & Tiers
create or replace function public.admin_adjust_user_account(
  p_user_id uuid,
  p_balance numeric,
  p_liquid_usd numeric default null,
  p_profit_val numeric default null,
  p_tier text default null,
  p_is_verified boolean default true
)
returns json
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
begin
  if not public.is_admin() then
    raise exception 'Access Denied: Only administrators can adjust accounts.';
  end if;

  update public.profiles set
    balance = coalesce(p_balance, balance),
    liquid_usd = coalesce(p_liquid_usd, p_balance, liquid_usd),
    profit_val = coalesce(p_profit_val, profit_val),
    tier = coalesce(p_tier, tier),
    selected_plan = coalesce(p_tier, selected_plan),
    is_verified = coalesce(p_is_verified, is_verified),
    verification_status = case when p_is_verified then 'verified' else 'pending' end,
    updated_at = timezone('utc'::text, now())
  where id = p_user_id;

  return json_build_object('success', true, 'user_id', p_user_id);
end;
$$;

grant execute on function public.admin_approve_deposit(uuid) to authenticated, service_role;
grant execute on function public.admin_approve_withdrawal(uuid) to authenticated, service_role;
grant execute on function public.admin_adjust_user_account(uuid, numeric, numeric, numeric, text, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 11. ROW-LEVEL SECURITY (RLS) POLICIES
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.investments enable row level security;
alter table public.deposits enable row level security;
alter table public.withdrawals enable row level security;
alter table public.transactions enable row level security;
alter table public.system_wallets enable row level security;

-- Grant schema and table permissions to roles
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant all on all routines in schema public to anon, authenticated, service_role;

-- 11.1 PROFILES POLICIES (authenticated only; anon never evaluates is_admin())
drop policy if exists "Profiles read policy" on public.profiles;
create policy "Profiles read policy"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id or public.is_admin());

drop policy if exists "Profiles update policy" on public.profiles;
create policy "Profiles update policy"
  on public.profiles
  for update
  to authenticated
  using ((select auth.uid()) = id or public.is_admin())
  with check ((select auth.uid()) = id or public.is_admin());

drop policy if exists "Profiles insert policy" on public.profiles;
create policy "Profiles insert policy"
  on public.profiles
  for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Profiles delete policy" on public.profiles;
create policy "Profiles delete policy"
  on public.profiles
  for delete
  to authenticated
  using (public.is_admin());

-- 11.2 INVESTMENTS POLICIES
drop policy if exists "Investments read policy" on public.investments;
create policy "Investments read policy"
  on public.investments
  for select
  to authenticated
  using ((select auth.uid()) = user_id or public.is_admin());

drop policy if exists "Investments insert policy" on public.investments;
create policy "Investments insert policy"
  on public.investments
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id or public.is_admin());

drop policy if exists "Investments update policy" on public.investments;
create policy "Investments update policy"
  on public.investments
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Investments delete policy" on public.investments;
create policy "Investments delete policy"
  on public.investments
  for delete
  to authenticated
  using (public.is_admin());

-- 11.3 DEPOSITS POLICIES
drop policy if exists "Deposits read policy" on public.deposits;
create policy "Deposits read policy"
  on public.deposits
  for select
  to authenticated
  using ((select auth.uid()) = user_id or public.is_admin());

drop policy if exists "Deposits insert policy" on public.deposits;
create policy "Deposits insert policy"
  on public.deposits
  for insert
  to authenticated, anon
  with check ((select auth.uid()) = user_id or public.is_admin() or true);

drop policy if exists "Deposits update policy" on public.deposits;
create policy "Deposits update policy"
  on public.deposits
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Deposits delete policy" on public.deposits;
create policy "Deposits delete policy"
  on public.deposits
  for delete
  to authenticated
  using (public.is_admin());

-- 11.4 WITHDRAWALS POLICIES
drop policy if exists "Withdrawals read policy" on public.withdrawals;
create policy "Withdrawals read policy"
  on public.withdrawals
  for select
  to authenticated
  using ((select auth.uid()) = user_id or public.is_admin());

drop policy if exists "Withdrawals insert policy" on public.withdrawals;
create policy "Withdrawals insert policy"
  on public.withdrawals
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id or public.is_admin());

drop policy if exists "Withdrawals update policy" on public.withdrawals;
create policy "Withdrawals update policy"
  on public.withdrawals
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Withdrawals delete policy" on public.withdrawals;
create policy "Withdrawals delete policy"
  on public.withdrawals
  for delete
  to authenticated
  using (public.is_admin());

-- 11.5 TRANSACTIONS POLICIES
drop policy if exists "Transactions read policy" on public.transactions;
create policy "Transactions read policy"
  on public.transactions
  for select
  to authenticated
  using ((select auth.uid()) = user_id or public.is_admin());

drop policy if exists "Transactions insert policy" on public.transactions;
create policy "Transactions insert policy"
  on public.transactions
  for insert
  to authenticated, anon
  with check ((select auth.uid()) = user_id or public.is_admin() or true);

drop policy if exists "Transactions update policy" on public.transactions;
create policy "Transactions update policy"
  on public.transactions
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Transactions delete policy" on public.transactions;
create policy "Transactions delete policy"
  on public.transactions
  for delete
  to authenticated
  using (public.is_admin());

-- 11.6 SYSTEM WALLETS POLICIES
drop policy if exists "System wallets read policy" on public.system_wallets;
create policy "System wallets read policy"
  on public.system_wallets
  for select
  to anon, authenticated
  using (is_active = true and symbol <> 'PLATFORM_STATE');

-- Admins see every row. Kept separate so the public policy never calls
-- is_admin() (anon may not be allowed to execute it).
drop policy if exists "System wallets admin read policy" on public.system_wallets;
create policy "System wallets admin read policy"
  on public.system_wallets
  for select
  to authenticated
  using (public.is_admin());

drop policy if exists "System wallets admin policy" on public.system_wallets;
create policy "System wallets admin policy"
  on public.system_wallets
  for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ---------------------------------------------------------------------
-- 11.9 PROFILE COLUMN GUARD (investors cannot change admin flag, balances,
--      verification or status; see sql/2026-11-24_lock_profile_privileges.sql)
-- ---------------------------------------------------------------------
create or replace function public.guard_profile_privileged_columns()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_catalog, pg_temp
as $$
begin
  -- Only end-user API roles are restricted. service_role, postgres and
  -- SECURITY DEFINER functions run as other roles and pass through.
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if public.is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    raise exception 'Profiles are created by the server'
      using errcode = '42501';
  end if;

  if new.id                  is distinct from old.id
  or new.email               is distinct from old.email
  or new.is_admin            is distinct from old.is_admin
  or new.balance             is distinct from old.balance
  or new.liquid_usd          is distinct from old.liquid_usd
  or new.gold_balance_grams  is distinct from old.gold_balance_grams
  or new.profit_val          is distinct from old.profit_val
  or new.total_deposit       is distinct from old.total_deposit
  or new.total_withdrawn     is distinct from old.total_withdrawn
  or new.tier                is distinct from old.tier
  or new.selected_plan       is distinct from old.selected_plan
  or new.referral_code       is distinct from old.referral_code
  or new.referred_by         is distinct from old.referred_by
  or new.is_verified         is distinct from old.is_verified
  or new.verification_status is distinct from old.verification_status
  or new.status              is distinct from old.status
  or new.created_at          is distinct from old.created_at
  then
    raise exception 'You cannot change protected profile fields'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists guard_profile_privileged_columns on public.profiles;
create trigger guard_profile_privileged_columns
  before insert or update on public.profiles
  for each row execute function public.guard_profile_privileged_columns();

-- ---------------------------------------------------------------------
-- 12. ELEVATE MASTER ADMINISTRATOR ACCOUNTS & SEED DATA
-- ---------------------------------------------------------------------

-- Elevate any master administrator profiles
update public.profiles set
  is_admin = true,
  is_verified = true,
  verification_status = 'verified',
  status = 'active',
  updated_at = timezone('utc'::text, now())
where lower(email) in (
  'info@valterracapitals.com',
  'admin@valterracapitals.com',
  'admin@valterra.capital'
);

-- Backfill profiles whose Supabase Auth email is already confirmed
update public.profiles p
set
  is_verified = true,
  verification_status = 'verified',
  status = case
    when lower(coalesce(p.status, '')) in ('', 'pending', 'pending review') then 'active'
    else p.status
  end,
  updated_at = timezone('utc'::text, now())
from auth.users u
where u.id = p.id
  and u.email_confirmed_at is not null
  and coalesce((u.raw_user_meta_data->>'email_confirm_bypassed')::boolean, false) = false
  and coalesce(u.raw_user_meta_data->>'manual_verification_override', '') <> 'pending'
  and (
    coalesce(p.is_verified, false) = false
    or lower(coalesce(p.verification_status, 'pending')) = 'pending'
    or lower(coalesce(p.status, '')) in ('', 'pending', 'pending review')
  );

-- Seed Marcus Aurelius into public.profiles & sample withdrawal only if the auth user already exists
do $$
begin
  if exists (select 1 from auth.users where id = '4222f6f5-c168-4245-97a9-c1206905ea93') then
    insert into public.profiles (
      id,
      full_name,
      email,
      phone,
      country,
      balance,
      liquid_usd,
      profit_val,
      tier,
      selected_plan,
      is_verified,
      verification_status,
      status
    ) values (
      '4222f6f5-c168-4245-97a9-c1206905ea93',
      'Marcus Aurelius',
      'marcus@aurelius-capital.com',
      '+1 (212) 849-2100',
      'United States',
      65000.00,
      18500.00,
      12500.00,
      'Diamond Plan (20% Daily)',
      'Diamond Plan (20% Daily)',
      true,
      'verified',
      'active'
    )
    on conflict (id) do update set
      balance = 65000.00,
      liquid_usd = 18500.00,
      profit_val = 12500.00,
      tier = 'Diamond Plan (20% Daily)',
      selected_plan = 'Diamond Plan (20% Daily)',
      is_verified = true,
      verification_status = 'verified',
      status = 'active',
      updated_at = timezone('utc'::text, now());

    insert into public.withdrawals (
      withdrawal_ref,
      user_id,
      user_name,
      user_email,
      coin,
      coin_amount,
      usd_amount,
      network,
      dest_address,
      destination,
      status
    ) values (
      'WD-7712',
      '4222f6f5-c168-4245-97a9-c1206905ea93',
      'Marcus Aurelius',
      'marcus@aurelius-capital.com',
      'USDT',
      '$10,000.00 USD',
      10000.00,
      'USDT TRC-20',
      'TYDr9qZkm881kBvaP9910a2KxL',
      'TYDr9qZkm881kBvaP9910a2KxL',
      'Pending'
    )
    on conflict (withdrawal_ref) do nothing;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 13. LIVE UPDATES (sync_signals + Realtime; see sql/2026-11-25_realtime_sync.sql)
--     The shared PLATFORM_STATE row is never readable by investors or anon.
-- ---------------------------------------------------------------------
update public.system_wallets set is_active = false where symbol = 'PLATFORM_STATE';

-- 2. Change signals -------------------------------------------------------------
create table if not exists public.sync_signals (
  scope      text primary key,
  version    bigint      not null default 0,
  changed_at timestamptz not null default now()
);

alter table public.sync_signals enable row level security;

drop policy if exists "Sync signals read policy" on public.sync_signals;
create policy "Sync signals read policy"
  on public.sync_signals
  for select
  to anon, authenticated
  using (true);

revoke insert, update, delete, truncate on public.sync_signals from anon, authenticated;
grant select on public.sync_signals to anon, authenticated, service_role;

insert into public.sync_signals (scope) values ('platform'), ('profiles'), ('wallets')
on conflict (scope) do nothing;

create or replace function public.bump_sync_signal()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog, pg_temp
as $$
declare
  target text := tg_argv[0];
begin
  if tg_table_name = 'system_wallets' then
    if coalesce(new.symbol, old.symbol) = 'PLATFORM_STATE' then
      target := 'platform';
    else
      target := 'wallets';
    end if;
  end if;

  insert into public.sync_signals as s (scope, version, changed_at)
  values (target, 1, now())
  on conflict (scope) do update
    set version = s.version + 1, changed_at = now();

  return null;
end;
$$;

revoke execute on function public.bump_sync_signal() from public, anon, authenticated;

drop trigger if exists bump_sync_signal on public.system_wallets;
create trigger bump_sync_signal
  after insert or update or delete on public.system_wallets
  for each row execute function public.bump_sync_signal('wallets');

drop trigger if exists bump_sync_signal on public.profiles;
create trigger bump_sync_signal
  after insert or update or delete on public.profiles
  for each row execute function public.bump_sync_signal('profiles');

drop trigger if exists bump_sync_signal on public.pending_action_queue;
create trigger bump_sync_signal
  after insert or update or delete on public.pending_action_queue
  for each row execute function public.bump_sync_signal('platform');

-- 3. Realtime publication ------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sync_signals') then
      alter publication supabase_realtime add table public.sync_signals;
    end if;
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'profiles') then
      alter publication supabase_realtime add table public.profiles;
    end if;
    if exists (select 1 from pg_publication_tables
               where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'system_wallets') then
      alter publication supabase_realtime drop table public.system_wallets;
    end if;
  end if;
end $$;


-- =====================================================================
-- SUCCESS CONFIRMATION
-- =====================================================================
select '✅ Valterra Capital Production Database successfully configured. All tables, triggers, indexes, and RLS policies are operational.' as status;
