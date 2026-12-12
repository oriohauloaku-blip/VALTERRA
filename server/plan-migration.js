// Plan migration: move an existing investor onto a different plan.
//
// A migration changes the plan the account is on (users.selected_plan / tier)
// and re-rates the contracts that are still running, so the new plan is what
// the account actually earns. Settled, rejected and completed contracts are
// history and are never rewritten.

import { getUserById, updateUser } from './store.js';
import { HttpError } from './core.js';
import { resolvePlan, isSamePlan } from '../lib/plans.js';
import { reRateContract, reRateLiveContracts } from './contracts.js';

// Kept as a named export: the contract re-rate is shared with the admin
// console's plan change (server/admin-users.js) and the tests import it here.
export { reRateContract };

/**
 * Migrate `caller` onto `planName`.
 *
 * Returns { changed, plan, previousPlan, investments } where `investments` is
 * the caller's full contract list after re-rating (null when the account has
 * no contracts yet).
 */
export async function migrateUserPlan({ db, caller, planName }) {
  if (!caller) throw new HttpError(401, 'Authentication required');

  const plan = resolvePlan(planName);
  if (!plan) throw new HttpError(400, 'That plan is not available.');

  const user = await getUserById(db, caller.id);
  if (!user) throw new HttpError(401, 'Authentication required');
  if (String(user.status || '').toLowerCase() === 'suspended') {
    throw new HttpError(403, 'Account suspended: plan changes are restricted by Compliance.');
  }

  const previousPlan = user.selected_plan || user.tier || null;
  if (isSamePlan(previousPlan, plan.name)) {
    return { changed: false, plan, previousPlan, investments: null };
  }

  // 1. Move the account onto the new plan. This is the record the dashboard,
  // the settings badge and the next sign-in all read.
  const updated = await updateUser(db, caller.id, {
    selected_plan: plan.name,
    tier: plan.name
  });
  if (!updated) throw new HttpError(401, 'Authentication required');

  // 2. Re-rate the contracts that are still earning, so the plan change is
  // real and not just a label. A failure here must not roll the plan back or
  // the user would be told the migration failed when the account did move.
  const investments = await reRateLiveContracts({
    db,
    userId: caller.id,
    email: updated.email || caller.email,
    plan
  });

  return { changed: true, plan, previousPlan, investments };
}
