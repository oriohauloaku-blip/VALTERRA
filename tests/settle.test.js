// Server-authoritative deposit settlement. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminUsers } from '../server/admin-users.js';
import { createFakeDb } from './helpers/fake-db.js';

const ADMIN_ID = 'cccccccc-0000-0000-0000-000000000003';
const USER_ID = 'aaaaaaaa-0000-0000-0000-000000000001';

const adminRow = () => ({
  id: ADMIN_ID, email: 'admin@example.com', full_name: 'Admin', is_admin: true,
  is_verified: true, verification_status: 'verified', status: 'active'
});

const investorRow = (extra = {}) => ({
  id: USER_ID, email: 'alice@example.com', full_name: 'Alice', is_admin: false,
  balance: 1000, liquid_usd: 200, profit_val: 0, total_deposit: 0,
  is_verified: true, verification_status: 'verified', status: 'active',
  ...extra
});

/** Build a world with an admin session and one investor. */
function makeWorld(investorExtra = {}, state = {}) {
  const fake = createFakeDb({
    users: [adminRow(), investorRow(investorExtra)],
    platform_state: { userInvestments: {}, userTransactions: {}, ...state }
  });
  fake.adminToken = fake.seedSession(ADMIN_ID);
  fake.investorToken = fake.seedSession(USER_ID);
  return fake;
}

const settle = (world, body, token = world.adminToken) =>
  handleAdminUsers({
    method: 'POST',
    authorization: `Bearer ${token}`,
    body,
    env: {},
    db: world.db
  });

const user = (world) => world.tables.users.find((u) => u.id === USER_ID);

test('approving a plan deposit credits principal + distributed profit and mirrors the contract', async () => {
  const world = makeWorld();
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-1', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 1000, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 100,
    coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-1234-ACT',
    txid: 'TX-1', txType: 'Plan Investment Approved', txDate: 'Dec 6, 2026'
  });

  assert.equal(res.status, 200);
  const u = user(world);
  assert.equal(u.balance, 2000, 'portfolio gains principal only — yield accrues over the day');
  assert.equal(u.liquid_usd, 200, 'no profit is credited at approval time');
  assert.equal(u.profit_val, 0, 'profit starts at 0.00 and counts up to the daily profit');
  assert.equal(u.total_deposit, 1000);

  const state = world.platformState;
  assert.equal(state.userInvestments[USER_ID][0].id, 'INV-1234-ACT');
  assert.equal(state.userInvestments['alice@example.com'][0].id, 'INV-1234-ACT');
  assert.equal(state.userTransactions[USER_ID][0].txid, 'TX-1');

  const inv = world.tables.investments.find((i) => i.contract_ref === 'INV-1234-ACT');
  assert.ok(inv, 'the contract is mirrored into the investments table');
  assert.equal(inv.user_id, USER_ID);
  assert.equal(Number(inv.amount), 1000);

  const tx = world.tables.transactions.find((t) => t.tx_hash === 'TX-1');
  assert.ok(tx, 'the ledger row is written to the transactions table');
});

test('a balance-funded plan does not re-add the escrowed principal to liquid', async () => {
  const world = makeWorld();
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-2', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 500, planName: 'Silver Plan', dailyRate: 0.15, dailyProfit: 75,
    fundingMethod: 'balance', isPlan: true, contractId: 'INV-B1', txid: 'TX-B1'
  });

  assert.equal(res.status, 200);
  const u = user(world);
  assert.equal(u.balance, 1500, 'escrowed principal is not re-added; no up-front yield');
  assert.equal(u.liquid_usd, 200, 'liquid is untouched at approval');
});

test('a non-plan crypto deposit adds cash and creates no contract', async () => {
  const world = makeWorld();
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-3', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 300, fundingMethod: 'crypto', isPlan: false, txid: 'TX-C1'
  });

  assert.equal(res.status, 200);
  const u = user(world);
  assert.equal(u.balance, 1300);
  assert.equal(u.liquid_usd, 500);
  assert.equal(world.tables.investments.length, 0, 'no contract row');
  assert.equal(world.platformState.userInvestments[USER_ID], undefined);
});

test('rejecting a balance-funded plan refunds escrow and drops the pending contract', async () => {
  const world = makeWorld({}, {
    userInvestments: { [USER_ID]: [{ id: 'INV-P1', planName: 'Silver Plan', status: 'Pending Approval' }] }
  });
  const res = await settle(world, {
    action: 'reject_deposit', depositId: 'DEP-4', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 500, fundingMethod: 'balance', contractId: 'INV-P1', planName: 'Silver Plan'
  });

  assert.equal(res.status, 200);
  assert.equal(user(world).liquid_usd, 700);
  assert.equal(world.platformState.userInvestments[USER_ID].length, 0);
});

test('a suspended investor is refused and nothing is written', async () => {
  const world = makeWorld({ status: 'suspended' });
  const before = JSON.stringify(world.tables.users);
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-5', userId: USER_ID, amount: 100, isPlan: false
  });

  assert.equal(res.status, 403);
  assert.equal(JSON.stringify(world.tables.users), before, 'no user row changed');
  assert.equal(world.tables.investments.length, 0);
  assert.equal(world.tables.transactions.length, 0);
});

test('a non-admin cannot settle a deposit', async () => {
  const world = makeWorld();
  const before = JSON.stringify(world.tables.users);
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-6', userId: USER_ID, amount: 100, isPlan: false
  }, world.investorToken);

  assert.equal(res.status, 403);
  assert.equal(JSON.stringify(world.tables.users), before);
});

test('a failed contract mirror aborts the settle instead of crediting a phantom', async () => {
  const world = makeWorld();
  // The platform-state write is the contract mirror; make it fail.
  const realWithTransaction = world.db.withTransaction;
  world.db.withTransaction = async (fn) => {
    throw new Error('blob write failed');
  };

  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-2', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 1000, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 100,
    coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-9999-ACT',
    txid: 'TX-2', txType: 'Plan Investment Approved', txDate: 'Dec 6, 2026'
  });

  world.db.withTransaction = realWithTransaction;

  assert.equal(res.status, 503, 'settle must fail loudly');
  assert.equal(res.body.success, false);
  assert.equal(user(world).balance, 1000, 'no money moved');
  assert.equal(world.tables.investments.length, 0, 'no contract row');
  assert.equal(world.tables.transactions.length, 0, 'no ledger row');
});

test('the contract is written to the blob before the profile is credited', async () => {
  const world = makeWorld();
  const order = [];
  const realQuery = world.db.query;
  world.db.query = async (text, params) => {
    const sql = String(text).replace(/\s+/g, ' ').trim().toLowerCase();
    if (sql.startsWith('update platform_state set state')) order.push('blob');
    if (sql.startsWith('update users set')) order.push('profile');
    return realQuery(text, params);
  };

  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-3', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 500, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 50,
    coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-7777-ACT',
    txid: 'TX-3', txType: 'Plan Investment Approved', txDate: 'Dec 6, 2026'
  });

  assert.equal(res.status, 200);
  assert.deepEqual(order, ['blob', 'profile'], 'contract lands before the credit');
  const state = world.platformState;
  assert.equal(state.userInvestments[USER_ID][0].id, 'INV-7777-ACT');
  assert.equal(state.userTransactions[USER_ID][0].txid, 'TX-3');
});

test('a duplicate settle for the same deposit is refused and does not double-credit', async () => {
const world = makeWorld();
world.tables.pending_action_queue.push({ id: 'DEP-DUP', status: 'Pending', user_id: USER_ID });
const body = {
action: 'approve_deposit', depositId: 'DEP-DUP', userId: USER_ID, userEmail: 'alice@example.com',
amount: 1000, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 100,
coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-DUP',
txid: 'TX-DUP', txType: 'Plan Investment Approved', txDate: 'Dec 6, 2026'
};
const first = await settle(world, body);
assert.equal(first.status, 200);
const afterFirst = JSON.stringify(user(world));
const txCount = world.tables.transactions.length;
const second = await settle(world, body);
assert.equal(second.status, 409);
assert.equal(second.body.code, 'already_settled');
assert.equal(JSON.stringify(user(world)), afterFirst, 'second settle must not move money');
assert.equal(world.tables.transactions.length, txCount, 'second settle must not write a ledger row');
assert.equal(world.tables.pending_action_queue.find((r) => r.id === 'DEP-DUP').status, 'Completed');
});

test('a failed settle releases the queue claim so it can be retried', async () => {
const world = makeWorld();
world.tables.pending_action_queue.push({ id: 'DEP-RETRY', status: 'Pending', user_id: USER_ID });
const realWithTransaction = world.db.withTransaction;
world.db.withTransaction = async (fn) => { throw new Error('blob write failed'); };
const res = await settle(world, {
action: 'approve_deposit', depositId: 'DEP-RETRY', userId: USER_ID, userEmail: 'alice@example.com',
amount: 1000, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 100,
coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-RETRY', txid: 'TX-RETRY'
});
world.db.withTransaction = realWithTransaction;
assert.equal(res.status, 503);
assert.equal(world.tables.pending_action_queue.find((r) => r.id === 'DEP-RETRY').status, 'Pending', 'claim released for retry');
assert.equal(user(world).balance, 1000, 'no money moved');
});

test('a duplicate withdrawal approval is refused and does not debit twice', async () => {
const world = makeWorld();
world.tables.pending_action_queue.push({ id: 'WD-DUP', status: 'Pending', user_id: USER_ID });
const body = { action: 'approve_withdrawal', withdrawalId: 'WD-DUP', userId: USER_ID, amount: 300, coin: 'USDT', destination: 'TAddr1' };
const first = await settle(world, body);
assert.equal(first.status, 200);
assert.equal(user(world).balance, 700);
assert.equal(user(world).liquid_usd, 0, 'liquid 200-300 floors at 0');
assert.equal(Number(user(world).total_withdrawn||0), 300);
const second = await settle(world, body);
assert.equal(second.status, 409);
assert.equal(second.body.code, 'already_settled');
assert.equal(user(world).balance, 700, 'no second debit');
assert.equal(Number(user(world).total_withdrawn||0), 300);
assert.equal(world.tables.transactions.filter(x=>x.type==='withdrawal').length, 1);
});

test('a duplicate deposit rejection does not refund escrow twice', async () => {
const world = makeWorld();
world.tables.pending_action_queue.push({ id: 'DEP-RJDUP', status: 'Pending', user_id: USER_ID });
const body = { action: 'reject_deposit', depositId: 'DEP-RJDUP', userId: USER_ID, userEmail: 'alice@example.com', amount: 500, fundingMethod: 'balance', contractId: '', planName: '' };
const first = await settle(world, body);
assert.equal(first.status, 200);
assert.equal(user(world).liquid_usd, 700);
const second = await settle(world, body);
assert.equal(second.status, 409);
assert.equal(user(world).liquid_usd, 700, 'no second refund');
});
