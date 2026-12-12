// Repair plan/contract drift and pause suspended accounts.
//
// Two things can leave an account and its contracts disagreeing:
//   - a plan change made before the migration re-rated contracts (the account
//     says Silver, the running contract still says Bronze);
//   - a suspension made before contracts carried `pausedAt`.
//
// This script re-rates every live contract onto the account's current plan and
// freezes the clock on suspended accounts. Settled/rejected contracts are left
// alone. Dry-run by default; pass --apply to write.
//
// Usage: node --env-file=.env scripts/repair-plan-contracts.mjs [--apply]

import { db } from '../lib/db.js';
import { listUsers, readPlatformState } from '../server/store.js';
import { readKeyed } from '../server/state.js';
import { resolvePlan, isSamePlan } from '../lib/plans.js';
import { reRateLiveContracts, pauseLiveContracts, isLiveContract } from '../server/contracts.js';

const apply = process.argv.includes('--apply');
const users = await listUsers(db);
const state = await readPlatformState(db);

let changed = 0;
for (const u of users) {
  if (!u || u.is_admin === true) continue;
  const plan = resolvePlan(u.selected_plan || u.tier);
  const list = readKeyed(state.userInvestments, u.id, u.email);
  const live = Array.isArray(list) ? list.filter(isLiveContract) : [];
  if (live.length === 0) continue;

  const mismatched = plan ? live.filter((inv) => !isSamePlan(inv.planName, plan.name)) : [];
  const suspended = String(u.status || '').toLowerCase() === 'suspended';
  const unpaused = suspended ? live.filter((inv) => !inv.pausedAt) : [];
  if (mismatched.length === 0 && unpaused.length === 0) continue;

  changed += 1;
  console.log(
    `${apply ? 'FIX' : 'WOULD FIX'} ${u.email} (${u.id}) plan=${plan ? plan.name : 'unknown'}` +
    (mismatched.length ? ` re-rate ${mismatched.map((i) => `${i.id}:${i.planName}`).join(', ')}` : '') +
    (unpaused.length ? ` pause ${unpaused.map((i) => i.id).join(', ')}` : '')
  );

  if (!apply) continue;
  if (mismatched.length > 0) {
    await reRateLiveContracts({ db, userId: u.id, email: u.email, plan });
  }
  if (unpaused.length > 0) {
    await pauseLiveContracts({ db, userId: u.id, email: u.email });
  }
}

console.log(`${apply ? 'Repaired' : 'Would repair'} ${changed} account(s).`);
process.exit(0);
