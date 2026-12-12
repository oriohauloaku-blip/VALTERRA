// Plan migration: an investor who picks a different plan moves onto it.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateUserPlan, reRateContract } from '../server/plan-migration.js';
import { resolvePlan, isSamePlan } from '../lib/plans.js';
import { createFakeDb } from './helpers/fake-db.js';

const USER_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const EMAIL = 'alice@example.com';

const seedUser = (extra = {}) => ({
  id: USER_ID,
  email: EMAIL,
  full_name: 'Alice Investor',
  selected_plan: 'Bronze Plan (10% Daily)',
  tier: 'Bronze Plan (10% Daily)',
  status: 'active',
  is_verified: true,
  verification_status: 'verified',
  ...extra
});

const caller = { id: USER_ID, email: EMAIL, isAdmin: false };

const seedState = (investments) => ({
  userInvestments: { [USER_ID]: investments, [EMAIL]: investments }
});

const liveContract = (extra = {}) => ({
  id: 'INV-1000-ACT',
  planName: 'Bronze Plan (10% Daily)',
  amount: 1000,
  dailyRate: 0.10,
  dailyProfit: 100,
  status: 'Active',
  startTimestamp: Date.now() - 86400000,
  accruedProfit: 100,
  totalEarned: 100,
  ...extra
});

test('the catalog resolves full labels, short names and bare keys', () => {
  assert.equal(resolvePlan('Silver Plan (15% Daily)').key, 'silver');
  assert.equal(resolvePlan('Silver Plan').key, 'silver');
  assert.equal(resolvePlan('silver').key, 'silver');
  assert.equal(resolvePlan('Diamond Plan (20% Daily)').rate, 0.20);
  assert.equal(resolvePlan('Platinum Plan'), null);
  assert.equal(resolvePlan(''), null);
});

test('two labels for the same plan compare equal', () => {
  assert.equal(isSamePlan('Bronze Plan (10% Daily)', 'bronze'), true);
  assert.equal(isSamePlan('Bronze Plan (10% Daily)', 'Gold Plan (18% Daily)'), false);
});

test('migrating changes the plan the account is on', async () => {
  const fake = createFakeDb({ users: [seedUser()], platform_state: seedState([]) });

  const result = await migrateUserPlan({ db: fake.db, caller, planName: 'Silver Plan (15% Daily)' });

  assert.equal(result.changed, true);
  assert.equal(result.plan.key, 'silver');
  assert.equal(result.previousPlan, 'Bronze Plan (10% Daily)');

  const row = fake.tables.users.find((u) => u.id === USER_ID);
  assert.equal(row.selected_plan, 'Silver Plan (15% Daily)');
  assert.equal(row.tier, 'Silver Plan (15% Daily)');
});

test('migrating re-rates the running contract and keeps what was earned', async () => {
  const fake = createFakeDb({
    users: [seedUser()],
    platform_state: seedState([liveContract()])
  });

  const result = await migrateUserPlan({ db: fake.db, caller, planName: 'Gold Plan (18% Daily)' });

  assert.equal(result.changed, true);
  const inv = result.investments.find((i) => i.id === 'INV-1000-ACT');
  assert.equal(inv.planName, 'Gold Plan (18% Daily)');
  assert.equal(inv.dailyRate, 0.18);
  assert.equal(inv.dailyProfit, 180, '1000 at 18% is 180/day');
  assert.equal(inv.accruedProfit, 100, 'profit already credited is untouched');
  assert.equal(inv.totalEarned, 100);
});

test('settled and rejected contracts are history and are never rewritten', async () => {
  const fake = createFakeDb({
    users: [seedUser()],
    platform_state: seedState([
      liveContract(),
      liveContract({ id: 'INV-OLD-SETTLED', status: 'Settled', planName: 'Bronze Plan (10% Daily)' }),
      liveContract({ id: 'INV-OLD-REJECTED', status: 'Rejected', planName: 'Bronze Plan (10% Daily)' })
    ])
  });

  const result = await migrateUserPlan({ db: fake.db, caller, planName: 'Diamond Plan (20% Daily)' });

  const settled = result.investments.find((i) => i.id === 'INV-OLD-SETTLED');
  const rejected = result.investments.find((i) => i.id === 'INV-OLD-REJECTED');
  assert.equal(settled.planName, 'Bronze Plan (10% Daily)');
  assert.equal(settled.dailyRate, 0.10);
  assert.equal(rejected.planName, 'Bronze Plan (10% Daily)');
});

test('choosing the plan the account is already on is a no-op', async () => {
  const fake = createFakeDb({ users: [seedUser()], platform_state: seedState([]) });

  const result = await migrateUserPlan({ db: fake.db, caller, planName: 'bronze' });

  assert.equal(result.changed, false);
  assert.equal(result.plan.key, 'bronze');
});

test('a plan the platform does not offer is refused', async () => {
  const fake = createFakeDb({ users: [seedUser()], platform_state: seedState([]) });

  await assert.rejects(
    () => migrateUserPlan({ db: fake.db, caller, planName: 'Platinum Plan (50% Daily)' }),
    (err) => err.status === 400
  );

  const row = fake.tables.users.find((u) => u.id === USER_ID);
  assert.equal(row.selected_plan, 'Bronze Plan (10% Daily)', 'a refused migration changes nothing');
});

test('a suspended account can still migrate its plan', async () => {
  const fake = createFakeDb({ users: [seedUser({ status: 'suspended' })], platform_state: seedState([]) });

  const result = await migrateUserPlan({ db: fake.db, caller, planName: 'Silver Plan (15% Daily)' });

  assert.equal(result.changed, true);
  assert.equal(result.plan.key, 'silver');
});

test('an unauthenticated caller cannot migrate', async () => {
  const fake = createFakeDb({ users: [seedUser()], platform_state: seedState([]) });

  await assert.rejects(
    () => migrateUserPlan({ db: fake.db, caller: null, planName: 'Silver Plan (15% Daily)' }),
    (err) => err.status === 401
  );
});

test('reRateContract does not mutate the contract it is given', () => {
  const original = liveContract();
  const next = reRateContract(original, resolvePlan('silver'));
  assert.equal(original.planName, 'Bronze Plan (10% Daily)');
  assert.equal(original.dailyRate, 0.10);
  assert.equal(next.planName, 'Silver Plan (15% Daily)');
  assert.equal(next.dailyProfit, 150);
});
