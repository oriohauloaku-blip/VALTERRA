-- =============================================================================
-- Fix: public deposit-wallet lookup fails with
--   "permission denied for function is_admin"
-- (run once in the Supabase SQL editor; safe to re-run)
-- =============================================================================
-- 2026-11-25_realtime_sync.sql gave system_wallets a single read policy for
-- anon + authenticated that calls public.is_admin(). On databases where the
-- anon role may not execute is_admin() (common with Supabase's hardened
-- defaults), every public read of the deposit wallets then errors out.
--
-- Split it in two so the public policy never calls is_admin():
--   * anon + authenticated : active wallets, never PLATFORM_STATE
--   * authenticated        : admins see every row
-- =============================================================================

begin;

drop policy if exists "System wallets read policy" on public.system_wallets;
create policy "System wallets read policy"
  on public.system_wallets
  for select
  to anon, authenticated
  using (is_active = true and symbol <> 'PLATFORM_STATE');

drop policy if exists "System wallets admin read policy" on public.system_wallets;
create policy "System wallets admin read policy"
  on public.system_wallets
  for select
  to authenticated
  using (public.is_admin());

commit;
