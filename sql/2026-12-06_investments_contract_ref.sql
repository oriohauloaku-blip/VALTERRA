-- =============================================================================
-- Investments: stable contract reference + realtime signals
-- (run once in the Supabase SQL editor; safe to re-run)
-- =============================================================================
-- 1. public.investments.id is a random uuid, while the app's contract id is
--    INV-xxxx-ACT. Nothing could join the two, so a contract written to the
--    table could never be recovered into the UI. contract_ref closes that gap.
--
-- 2. The realtime triggers only covered system_wallets, profiles and
--    pending_action_queue. A write to investments / transactions / deposits /
--    withdrawals never notified an open device. Add them.
-- =============================================================================

begin;

alter table public.investments add column if not exists contract_ref text;
create unique index if not exists idx_investments_contract_ref
  on public.investments(contract_ref)
  where contract_ref is not null;

-- Backfill: the settle path stores the app contract id in tx_hash when no
-- chain hash was supplied, so use it as the reference for existing rows.
update public.investments
   set contract_ref = tx_hash
 where contract_ref is null
   and tx_hash is not null
   and tx_hash <> '';

-- Realtime: bump the platform signal for every table the app reads.
do $$
declare
  t text;
begin
  foreach t in array array['investments', 'transactions', 'deposits', 'withdrawals']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists bump_sync_signal on public.%I', t);
      execute format(
        'create trigger bump_sync_signal after insert or update or delete on public.%I for each row execute function public.bump_sync_signal(''platform'')',
        t
      );
    end if;
  end loop;
end $$;

commit;
