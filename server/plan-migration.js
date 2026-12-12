// Plan migration: move an existing investor onto a different plan.
//
// A migration changes the plan the account is on (users.selected_plan / tier)
// and re-rates the contracts that are still running, so the new plan is what
// the account actually earns. Settled, rejected and completed contracts are
// history and are never rewritten.

import { getUserById, updateUser } from './store.js';
import { mutatePlatformState, applyOperation, HttpError } from './core.js';
import { readKeyed } from './state.js';
import { resolvePlan, isSamePlan } from '../lib/plans.js';

// Statuses whose rate still applies to future yield.
const LIVE_STATUSES = new Set(['active', 'compounding', 'pending approval', 'pending', 'pending verification']);

const isLive = (inv) => LIVE_STATUSES.has(String((inv && inv.status) || '').trim().toLowerCase());

/**
 * Re-rate one contract onto `plan`, keeping everything already earned.
 * Returns a new object; the input is not mutated.
 */
export function reRateContract(inv, plan) {
  if (!inv || !plan) return inv;
  const amount = Number(inv.amount) || 0;
  return Object.assign({}, inv, {
    planName: plan.name,
    dailyRate: plan.rate,
    dailyProfit: Number((amount * plan.rate).toFixed(2))
  });
}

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
  //    the settings badge and the next sign-in all read.
  const updated = await updateUser(db, caller.id, {
    selected_plan: plan.name,
    tier: plan.name
  });
  if (!updated) throw new HttpError(401, 'Authentication required');

  // 2. Re-rate the contracts that are still earning, so the plan change is
  //    real and not just a label.
  let investments = null;
  try {
    const { state } = await mutatePlatformState(db, (current) => {
      const currentList = readKeyed(current.userInvestments, caller.id, caller.email);
      if (!Array.isArray(currentList) || currentList.length === 0) return null;
      const next = currentList.map((inv) => (isLive(inv) ? reRateContract(inv, plan) : inv));
      applyOperation(current, { op: 'setInvestments', investments: next }, caller);
      return next;
    });
    const after = readKeyed(state.userInvestments, caller.id, caller.email);
    investments = Array.isArray(after) ? after : null;
  } catch (err) {
    // The plan itself is already saved; a contract re-rate failure must not
    // roll that back or the user would be told the migration failed when the
    // account did move. Surface it in the logs instead.
    console.error('[plan-migration] contract re-rate failed:', err.message);
  }

  return { changed: true, plan, previousPlan, investments };
}
