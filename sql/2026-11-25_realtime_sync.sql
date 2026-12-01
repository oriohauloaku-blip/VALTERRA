-- =============================================================================
-- Live cross-device updates + hide the shared platform state
-- (run once in the Supabase SQL editor; safe to re-run)
-- =============================================================================
-- 1. The PLATFORM_STATE row in system_wallets holds every investor's deposits,
--    withdrawals, plans and ledger. It was marked is_active, and the read
--    policy lets anyone read active wallets with the public key, so anyone
--    could download it. After this only admins (and the server) can read it.
--
-- 2. public.sync_signals: one tiny row per data area, bumped by triggers
--    whenever that data changes. Browsers subscribe to it with Supabase
--    Realtime and then re-read their own view through the normal APIs. The
--    signal carries no data, so it is safe for any signed-in user to receive.
--
-- 3. Realtime publication: sync_signals and profiles (investors get changes
--    to their own row only; RLS applies). system_wallets is removed so the
--    platform state is never pushed over Realtime.
-- =============================================================================

begin;

-- 1. Hide PLATFORM_STATE ------------------------------------------------------
update public.system_wallets set is_active = false where symbol = 'PLATFORM_STATE';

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
grant select on public.sync_signals to anon, authenticated;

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

do $$
begin
  if to_regclass('public.pending_action_queue') is not null then
    execute 'drop trigger if exists bump_sync_signal on public.pending_action_queue';
    execute 'create trigger bump_sync_signal after insert or update or delete on public.pending_action_queue for each row execute function public.bump_sync_signal(''platform'')';
  end if;
end $$;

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

commit;
