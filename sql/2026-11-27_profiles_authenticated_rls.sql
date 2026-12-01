-- =============================================================================
-- Fix: prevent anon role from evaluating public.is_admin() on public.profiles
-- (run once in the Supabase SQL editor; safe to re-run)
-- =============================================================================
-- Previously "Profiles read policy" and "Profiles insert policy" applied to
-- `authenticated, anon` while calling `public.is_admin()`. Unauthenticated
-- requests (anon) or databases where anon lacks execute on is_admin() returned
-- 401 Unauthorized on /rest/v1/profiles. Anon users never own or create profiles.
-- =============================================================================

begin;

drop policy if exists "Profiles read policy" on public.profiles;
create policy "Profiles read policy"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id or public.is_admin());

drop policy if exists "Profiles insert policy" on public.profiles;
create policy "Profiles insert policy"
  on public.profiles
  for insert
  to authenticated
  with check (public.is_admin());

commit;
