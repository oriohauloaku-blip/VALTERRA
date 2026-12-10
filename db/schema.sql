-- =====================================================================
-- VALTERRA CAPITAL | POSTGRESQL SCHEMA
-- =====================================================================
-- Plain PostgreSQL 14+ (tested on Neon). No Supabase, no auth schema,
-- no row-level security: every write goes through the Next.js server,
-- which authenticates the caller and enforces access rules in code.
--
-- Run with:  npm run db:migrate
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 1. USERS (email/password)
-- ---------------------------------------------------------------------
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text,
  full_name text,
  phone text default '',
  country text default 'United States',
  balance numeric(15, 2) not null default 0.00,
  liquid_usd numeric(15, 2) not null default 0.00,
  gold_balance_grams numeric(12, 4) not null default 0.0000,
  profit_val numeric(15, 2) not null default 0.00,
  total_deposit numeric(15, 2) not null default 0.00,
  total_withdrawn numeric(15, 2) not null default 0.00,
  tier text not null default 'Standard Investor',
  selected_plan text not null default 'Standard Investor',
  referral_code text unique,
  referred_by text,
  is_admin boolean not null default false,
  is_verified boolean not null default false,
  verification_status text not null default 'pending',
  status text not null default 'pending',
      created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_users_email_lower on users (lower(email));
-- Google OAuth removed (email+password only); drop legacy columns:
alter table users drop column if exists oauth_provider;
alter table users drop column if exists oauth_subject;
create index if not exists idx_users_referral_code on users (referral_code);
create index if not exists idx_users_is_admin on users (is_admin);

-- ---------------------------------------------------------------------
-- 2. SESSIONS (opaque tokens, stored hashed)
-- ---------------------------------------------------------------------
create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  user_agent text,
  ip text,
  created_at timestamptz not null default now()
);
create index if not exists idx_sessions_user on sessions (user_id);
create index if not exists idx_sessions_expiry on sessions (expires_at);

-- ---------------------------------------------------------------------
-- 3. EMAIL VERIFICATION & PASSWORD RESET TOKENS
-- ---------------------------------------------------------------------
create table if not exists email_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_email_verifications_user on email_verifications (user_id);

create table if not exists password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_password_resets_user on password_resets (user_id);

-- ---------------------------------------------------------------------
-- 4. SYSTEM DEPOSIT WALLETS
-- ---------------------------------------------------------------------
create table if not exists system_wallets (
  symbol text primary key,
  name text not null,
  network text not null,
  address text not null,
  qr_image_url text,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into system_wallets (symbol, name, network, address, is_active) values
  ('BTC', 'Bitcoin', 'Bitcoin Network (Native SegWit)', 'bc1qys6e5mlw74auurpap72kmumdf0d9y24geqmc44', true),
  ('ETH', 'Ethereum', 'ERC-20 (Ethereum Mainnet)', '0xe76d607f3Df287A5Fdf634a85eA2163e093Ed736', true),
  ('USDT', 'Tether USD', 'TRC-20 (Tron Network)', 'TGYZSqPg3tXv43bf92r31Q5RdBaRQvH5xp', true),
  ('SOL', 'Solana', 'Solana Network', '2EownSSVs', true)
on conflict (symbol) do update set
  name = excluded.name,
  network = excluded.network,
  address = excluded.address,
  is_active = excluded.is_active,
  updated_at = now();

-- ---------------------------------------------------------------------
-- 5. PLATFORM STATE (single JSONB document with optimistic concurrency)
-- ---------------------------------------------------------------------
create table if not exists platform_state (
  id int primary key default 1 check (id = 1),
  state jsonb not null default '{}'::jsonb,
  version bigint not null default 1,
  updated_at timestamptz not null default now()
);
insert into platform_state (id, state, version) values (1, '{}'::jsonb, 1)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 6. PENDING ACTION QUEUE
-- ---------------------------------------------------------------------
create table if not exists pending_action_queue (
  id text primary key,
  item_type text not null default 'deposit',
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
  status text not null default 'Pending',
  notes text default '',
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists idx_pending_queue_status on pending_action_queue (status);
create index if not exists idx_pending_queue_type on pending_action_queue (item_type);
create index if not exists idx_pending_queue_user_email on pending_action_queue (user_email);
create index if not exists idx_pending_queue_created on pending_action_queue (created_at desc);

-- ---------------------------------------------------------------------
-- 7. INVESTMENTS / CONTRACTS
-- ---------------------------------------------------------------------
create table if not exists investments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  contract_ref text unique,
  plan_name text not null,
  deposit_amount numeric(15, 2) not null default 0.00,
  amount numeric(15, 2) not null default 0.00,
  daily_profit_rate numeric(5, 2) not null default 0.10,
  daily_rate numeric(5, 2) not null default 0.10,
  daily_profit numeric(15, 2) default 0.00,
  duration_days int default 7,
  accrued_profit numeric(15, 2) default 0.00,
  status text default 'active',
  funding_method text default 'crypto',
  tx_hash text,
  started_at timestamptz not null default now(),
  ends_at timestamptz default now() + interval '7 days',
  last_profit_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists idx_investments_user_id on investments (user_id);
create index if not exists idx_investments_status on investments (status);

-- ---------------------------------------------------------------------
-- 8. DEPOSITS
-- ---------------------------------------------------------------------
create table if not exists deposits (
  id uuid primary key default gen_random_uuid(),
  deposit_ref text unique,
  user_id uuid not null references users(id) on delete cascade,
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
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists idx_deposits_user_id on deposits (user_id);
create index if not exists idx_deposits_status on deposits (status);
create index if not exists idx_deposits_ref on deposits (deposit_ref);

-- ---------------------------------------------------------------------
-- 9. WITHDRAWALS
-- ---------------------------------------------------------------------
create table if not exists withdrawals (
  id uuid primary key default gen_random_uuid(),
  withdrawal_ref text unique,
  user_id uuid not null references users(id) on delete cascade,
  user_name text,
  user_email text,
  coin text default 'USDT',
  coin_amount text,
  usd_amount numeric(15, 2) not null check (usd_amount > 0),
  network text default 'TRC-20',
  dest_address text,
  destination text,
  status text default 'Pending',
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists idx_withdrawals_user_id on withdrawals (user_id);
create index if not exists idx_withdrawals_status on withdrawals (status);
create index if not exists idx_withdrawals_ref on withdrawals (withdrawal_ref);

-- ---------------------------------------------------------------------
-- 10. TRANSACTIONS LEDGER
-- ---------------------------------------------------------------------
create table if not exists transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  type text not null,
  category text default 'general',
  amount numeric(15, 2) not null,
  currency text not null default 'USD',
  status text default 'pending',
  tx_hash text,
  wallet_address text,
  plan_name text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_transactions_user_id on transactions (user_id);
create index if not exists idx_transactions_status on transactions (status);
create index if not exists idx_transactions_type on transactions (type);
