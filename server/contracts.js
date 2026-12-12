// Contract lifecycle helpers shared by plan migration and account suspension.
//
// A contract's yield is time-based: it accrues from `startTimestamp` at
// `dailyProfit` per day. Two account-level events change that timeline:
//
//   - a plan migration re-rates the live contracts onto the new plan, so the
//     account and the contracts it earns on always name the same plan;
//   - a suspension pauses them. `pausedAt` freezes the accrual clock, and
//     resuming shifts `startTimestamp` forward by the paused duration so the
//     investor loses nothing and earns nothing while restricted.
//
// Settled, rejected and completed contracts are history and are never touched.

import { mutatePlatformState } from './core.js';
import { readKeyed, writeKeyed } from './state.js';

// Statuses whose rate still applies to future yield.
const LIVE_STATUSES = new Set(['active', 'compounding', 'pending approval', 'pending', 'pending verification']);

export const isLiveContract = (inv) =>
  LIVE_STATUSES.has(String((inv && inv.status) || '').trim().toLowerCase());

/** Re-rate one contract onto `plan`, keeping everything already earned. */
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
 * Apply `map` to the caller's contract list and persist it.
 * Returns the stored list after the write, or null when there is nothing to do.
 */
async function mutateContracts({ db, userId, email, map }) {
  if (!db || (!userId && !email)) return null;
  try {
    const { state } = await mutatePlatformState(db, (current) => {
      const currentList = readKeyed(current.userInvestments, userId, email);
      if (!Array.isArray(currentList) || currentList.length === 0) return null;
      const next = currentList.map((inv) => (inv ? map(inv) : inv));
      if (!current.userInvestments || typeof current.userInvestments !== 'object') current.userInvestments = {};
      writeKeyed(current.userInvestments, { userId, email }, next);
      return next;
    });
    const after = readKeyed(state.userInvestments, userId, email);
    return Array.isArray(after) ? after : null;
  } catch (err) {
    console.error('[contracts] contract update failed:', err.message);
    return null;
  }
}

/** Move every live contract onto `plan`. Returns the stored list (or null). */
export async function reRateLiveContracts({ db, userId, email, plan }) {
  if (!plan) return null;
  return mutateContracts({
    db,
    userId,
    email,
    map: (inv) => (isLiveContract(inv) ? reRateContract(inv, plan) : inv)
  });
}

/** Freeze the accrual clock on every live contract. */
export async function pauseLiveContracts({ db, userId, email, at = Date.now() }) {
  return mutateContracts({
    db,
    userId,
    email,
    map: (inv) => {
      if (!isLiveContract(inv) || inv.pausedAt) return inv;
      return Object.assign({}, inv, { pausedAt: at });
    }
  });
}

/** Resume the accrual clock, shifting the start forward by the paused time. */
export async function resumeLiveContracts({ db, userId, email, at = Date.now() }) {
  return mutateContracts({
    db,
    userId,
    email,
    map: (inv) => {
      if (!isLiveContract(inv) || !inv.pausedAt) return inv;
      const pausedMs = Math.max(0, at - Number(inv.pausedAt));
      const next = Object.assign({}, inv);
      const start = Number(inv.startTimestamp);
      if (Number.isFinite(start) && start > 0) next.startTimestamp = start + pausedMs;
      delete next.pausedAt;
      return next;
    }
  });
}
