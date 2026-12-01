-- =============================================================================
-- Lock down public.profiles (run once in the Supabase SQL editor; safe to re-run)
-- =============================================================================
-- Before this migration any signed-in investor could, with only the public key:
--   * set is_admin = true on their own row (and become an administrator),
--   * change their own balance, verification and account status,
--   * read every investor's profile (the read policy ended in "or true"),
--   * insert profile rows (insert policy was "with check (true)").
--
-- After it:
--   * investors can still update their own name, phone and country directly;
--   * protected columns can only change through the server (service role),
--     SECURITY DEFINER functions (signup trigger, admin_* RPCs) or an admin;
--   * investors can read only their own profile; admins can read all;
--   * profile rows are created only by the signup trigger or the server.
-- =============================================================================

begin;

-- 1. Column guard ------------------------------------------------------------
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

-- 2. Policies ----------------------------------------------------------------
drop policy if exists "Profiles read policy" on public.profiles;
create policy "Profiles read policy"
  on public.profiles
  for select
  to authenticated, anon
  using ((select auth.uid()) = id or public.is_admin());

drop policy if exists "Profiles insert policy" on public.profiles;
create policy "Profiles insert policy"
  on public.profiles
  for insert
  to authenticated, anon
  with check (public.is_admin());

-- The update policy (own row or admin) stays; the trigger above limits which
-- columns a non-admin may change.

commit;
