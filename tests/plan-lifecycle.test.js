// Plan lifecycle: an admin plan change re-rates the contracts, and a
// suspension pauses the investment until the account is reinstated.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminUsers } from '../server/admin-users.js';
import { pauseLiveContracts, resumeLiveContracts, reRateLiveContracts } from '../server/contracts.js';
import { resolvePlan } from '../lib/plans.js';
import { createFakeDb } from './helpers/fake-db.js';

const ADMIN_ID = 'cccccccc-0000-0000-0000-000000000003';
const USER_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const EMAIL = 'alice@example.com';

const adminRow = () => ({
  id: ADMIN_ID, email: 'admin@example.com', full_name: 'Admin', is_admin: true,
  is_verified: true, verification_status: 'verified', status: 'active'
});

const investorRow = (extra = {}) => ({
  id: USER_ID, email: EMAIL, full_name: 'Alice', is_admin: false,
  selected_plan: 'Bronze Plan (10% Daily)', tier: 'Bronze Plan (10% Daily)',
  balance: 1000, liquid_usd: 200, profit_val: 0,
  is_verified: true, verification_status: 'verified', status: 'active',
  ...extra
});

const liveContract = (extra = {}) => ({
  id: 'INV-1000-ACT',
  planName: 'Bronze Plan (10% Daily)',
  amount: 1000,
  dailyRate: 0.10,
  dailyProfit: 100,
  status: 'Active',
  startTimestamp: 1_700_000_000_000,
  accruedProfit: 50,
  totalEarned: 50,
  ...extra
});

function makeWorld(investorExtra = {}, investments = [liveContract()]) {
  const fake = createFakeDb({
    users: [adminRow(), investorRow(investorExtra)],
    platform_state: {
      userInvestments: { [USER_ID]: investments, [EMAIL]: investments },
      userTransactions: {}
    }
  });
  fake.adminToken = fake.seedSession(ADMIN_ID);
  return fake;
}

const patch = (world, body) =>
  handleAdminUsers({
    method: 'PATCH',
    authorization: `Bearer ${world.adminToken}`,
    body,
    env: {},
    db: world.db
  });

const contracts = (world) => (world.platformState?.userInvestments?.[USER_ID]) || [];

test('an admin plan change re-rates the live contracts onto the new plan', async () => {
  const world = makeWorld();
  const res = await patch(world, {
    id: USER_ID,
    selected_plan: 'Silver Plan (15% Daily)',
    tier: 'Silver Plan (15% Daily)'
  });

  assert.equal(res.status, 200);
  const inv = contracts(world).find((i) => i.id === 'INV-1000-ACT');
  assert.equal(inv.planName, 'Silver Plan (15% Daily)');
  assert.equal(inv.dailyRate, 0.15);
  assert.equal(inv.dailyProfit, 150);
  assert.equal(inv.accruedProfit, 50, 'profit already credited is untouched');
});

test('suspending an account pauses its live contracts', async () => {
  const world = makeWorld();
  const res = await patch(world, { id: USER_ID, status: 'suspended' });

  assert.equal(res.status, 200);
  const inv = contracts(world).find((i) => i.id === 'INV-1000-ACT');
  assert.ok(Number(inv.pausedAt) > 0, 'the accrual clock is frozen');
});

test('reinstating an account shifts the contract clock past the paused time', async () => {
  const world = makeWorld();
  await patch(world, { id: USER_ID, status: 'suspended' });
  const paused = contracts(world).find((i) => i.id === 'INV-1000-ACT');
  const pausedAt = Number(paused.pausedAt);
  assert.ok(pausedAt > 0);

  const beforeResume = Date.now();
  await patch(world, { id: USER_ID, status: 'active' });
  const resumed = contracts(world).find((i) => i.id === 'INV-1000-ACT');

  assert.equal(resumed.pausedAt, undefined, 'the pause marker is cleared');
  const shift = Number(resumed.startTimestamp) - 1_700_000_000_000;
  assert.ok(shift >= 0, 'the start never moves backwards');
  assert.ok(shift >= beforeResume - pausedAt, 'the shift covers the paused window');
  assert.ok(shift <= Date.now() - pausedAt + 5, 'the shift is exactly the paused window');
});

test('a settled contract is never paused or re-rated', async () => {
  const world = makeWorld({}, [
    liveContract(),
    liveContract({ id: 'INV-OLD-SETTLED', status: 'Settled' })
  ]);

  await patch(world, { id: USER_ID, status: 'suspended' });
  await patch(world, { id: USER_ID, selected_plan: 'Gold Plan (18% Daily)', tier: 'Gold Plan (18% Daily)' });

  const settled = contracts(world).find((i) => i.id === 'INV-OLD-SETTLED');
  assert.equal(settled.planName, 'Bronze Plan (10% Daily)');
  assert.equal(settled.pausedAt, undefined);
});

test('pause and resume are idempotent', async () => {
  const world = makeWorld();
  const plan = resolvePlan('silver');

  await pauseLiveContracts({ db: world.db, userId: USER_ID, email: EMAIL, at: 1_700_000_100_000 });
  const first = contracts(world).find((i) => i.id === 'INV-1000-ACT');
  await pauseLiveContracts({ db: world.db, userId: USER_ID, email: EMAIL, at: 1_700_000_200_000 });
  const second = contracts(world).find((i) => i.id === 'INV-1000-ACT');
  assert.equal(second.pausedAt, first.pausedAt, 'a second pause does not move the clock');

  await resumeLiveContracts({ db: world.db, userId: USER_ID, email: EMAIL, at: 1_700_000_300_000 });
  const resumed = contracts(world).find((i) => i.id === 'INV-1000-ACT');
  assert.equal(resumed.startTimestamp, 1_700_000_000_000 + 200_000);

  await reRateLiveContracts({ db: world.db, userId: USER_ID, email: EMAIL, plan });
  const rated = contracts(world).find((i) => i.id === 'INV-1000-ACT');
  assert.equal(rated.planName, 'Silver Plan (15% Daily)');
});
