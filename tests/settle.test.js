// Server-authoritative deposit settlement. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAdminUsers } from '../server/admin-users.js';

const ADMIN_ID = 'cccccccc-0000-0000-0000-000000000003';
const USER_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const env = { SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_ROLE_KEY: 'k' };

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function makeWorld(profile, blob) {
  const world = {
    profile: { ...profile },
    blob: { address: JSON.stringify(blob), updated_at: '2026-12-06T00:00:00.000Z' },
    writes: []
  };
  world.fetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);
    if (u.includes('/auth/v1/user')) return json({ id: ADMIN_ID, email: 'admin@example.com' });
    if (u.includes('/rest/v1/profiles') && u.includes('select=id,email,is_admin')) {
      return json([{ id: ADMIN_ID, email: 'admin@example.com', is_admin: true }]);
    }
    if (u.includes('/rest/v1/profiles') && method === 'GET') return json([{ ...world.profile }]);
    if (u.includes('/rest/v1/profiles') && method === 'PATCH') {
      const body = JSON.parse(init.body);
      world.writes.push({ table: 'profiles', body });
      world.profile = { ...world.profile, ...body };
      return json([world.profile]);
    }
    if (u.includes('/rest/v1/investments') && method === 'POST') {
      world.writes.push({ table: 'investments', body: JSON.parse(init.body) });
      return json([{}], 201);
    }
    if (u.includes('/rest/v1/transactions') && method === 'POST') {
      world.writes.push({ table: 'transactions', body: JSON.parse(init.body) });
      return json([{}], 201);
    }
    if (u.includes('/rest/v1/system_wallets') && method === 'GET') return json([world.blob]);
    if (u.includes('/rest/v1/system_wallets') && method === 'PATCH') {
      const body = JSON.parse(init.body);
      world.blob = { address: body.address, updated_at: body.updated_at };
      return json([world.blob]);
    }
    if (u.includes('/rest/v1/pending_action_queue') && method === 'PATCH') {
      world.writes.push({ table: 'queue', body: JSON.parse(init.body) });
      return json([]);
    }
    throw new Error(`unexpected ${method} ${u}`);
  };
  return world;
}

const settle = (world, body) =>
  handleAdminUsers({ method: 'POST', authorization: 'Bearer admin-token', body, env, fetchImpl: world.fetch });

const baseProfile = () => ({
  id: USER_ID, email: 'alice@example.com', balance: 1000, liquid_usd: 200,
  profit_val: 0, total_deposit: 0, status: 'active'
});

test('approving a plan deposit credits principal + distributed profit and mirrors the contract', async () => {
  const world = makeWorld(baseProfile(), { userInvestments: {}, userTransactions: {} });
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-1', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 1000, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 100,
    coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-1234-ACT',
    txid: 'TX-1', txType: 'Plan Investment Approved', txDate: 'Dec 6, 2026'
  });

  assert.equal(res.status, 200);
  assert.equal(world.profile.balance, 2100, 'portfolio gains principal + distributed profit');
  assert.equal(world.profile.liquid_usd, 300, 'liquid gains distributed profit only');
  assert.equal(world.profile.profit_val, 100);
  assert.equal(world.profile.total_deposit, 1000);

  const state = JSON.parse(world.blob.address);
  assert.equal(state.userInvestments[USER_ID][0].id, 'INV-1234-ACT');
  assert.equal(state.userInvestments['alice@example.com'][0].id, 'INV-1234-ACT');
  assert.equal(state.userTransactions[USER_ID][0].txid, 'TX-1');
  assert.equal(world.writes.some((w) => w.table === 'queue' && w.body.status === 'Completed'), true);
});

test('a balance-funded plan does not re-add the escrowed principal to liquid', async () => {
  const world = makeWorld(baseProfile(), { userInvestments: {}, userTransactions: {} });
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-2', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 500, planName: 'Silver Plan', dailyRate: 0.15, dailyProfit: 75,
    fundingMethod: 'balance', isPlan: true, contractId: 'INV-B1', txid: 'TX-B1'
  });

  assert.equal(res.status, 200);
  assert.equal(world.profile.balance, 1575);
  assert.equal(world.profile.liquid_usd, 275, 'only the distributed profit lands in liquid');
});

test('a non-plan crypto deposit adds cash and creates no contract', async () => {
  const world = makeWorld(baseProfile(), { userInvestments: {}, userTransactions: {} });
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-3', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 300, fundingMethod: 'crypto', isPlan: false, txid: 'TX-C1'
  });

  assert.equal(res.status, 200);
  assert.equal(world.profile.balance, 1300);
  assert.equal(world.profile.liquid_usd, 500);
  assert.equal(world.writes.some((w) => w.table === 'investments'), false);
  assert.equal(JSON.parse(world.blob.address).userInvestments[USER_ID], undefined);
});

test('rejecting a balance-funded plan refunds escrow and drops the pending contract', async () => {
  const world = makeWorld(baseProfile(), {
    userInvestments: { [USER_ID]: [{ id: 'INV-P1', planName: 'Silver Plan', status: 'Pending Approval' }] },
    userTransactions: {}
  });
  const res = await settle(world, {
    action: 'reject_deposit', depositId: 'DEP-4', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 500, fundingMethod: 'balance', contractId: 'INV-P1', planName: 'Silver Plan'
  });

  assert.equal(res.status, 200);
  assert.equal(world.profile.liquid_usd, 700);
  assert.equal(JSON.parse(world.blob.address).userInvestments[USER_ID].length, 0);
  assert.equal(world.writes.some((w) => w.table === 'queue' && w.body.status === 'Rejected'), true);
});

test('a suspended investor is refused and nothing is written', async () => {
  const world = makeWorld({ ...baseProfile(), status: 'suspended' }, { userInvestments: {}, userTransactions: {} });
  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-5', userId: USER_ID, amount: 100, isPlan: false
  });

  assert.equal(res.status, 403);
  assert.equal(world.writes.length, 0);
});

test('a non-admin cannot settle a deposit', async () => {
  const world = makeWorld(baseProfile(), { userInvestments: {}, userTransactions: {} });
  const investorFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/auth/v1/user')) return json({ id: USER_ID, email: 'alice@example.com' });
    if (u.includes('/rest/v1/profiles') && u.includes('select=id,email,is_admin')) {
      return json([{ id: USER_ID, email: 'alice@example.com', is_admin: false }]);
    }
    return world.fetch(url, init);
  };
  const res = await handleAdminUsers({
    method: 'POST', authorization: 'Bearer investor-token', env, fetchImpl: investorFetch,
    body: { action: 'approve_deposit', depositId: 'DEP-6', userId: USER_ID, amount: 100, isPlan: false }
  });

  assert.equal(res.status, 403);
  assert.equal(world.writes.length, 0);
});

test('a failed contract mirror aborts the settle instead of crediting a phantom', async () => {
  const world = makeWorld(baseProfile(), { userInvestments: {}, userTransactions: {} });
  const realFetch = world.fetch;
  world.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (u.includes('/rest/v1/system_wallets') && method === 'PATCH') {
      return json({ message: 'blob write failed' }, 500);
    }
    return realFetch(url, init);
  };

  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-2', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 1000, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 100,
    coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-9999-ACT',
    txid: 'TX-2', txType: 'Plan Investment Approved', txDate: 'Dec 6, 2026'
  });

  assert.equal(res.status, 503, 'settle must fail loudly');
  assert.equal(res.body.success, false);
  assert.equal(world.profile.balance, 1000, 'no money moved');
  assert.equal(world.writes.filter(w => w.table === 'profiles').length, 0, 'profile untouched');
  assert.equal(world.writes.filter(w => w.table === 'queue').length, 0, 'deposit stays pending');
});

test('the contract is written to the blob before the profile is credited', async () => {
  const world = makeWorld(baseProfile(), { userInvestments: {}, userTransactions: {} });
  const order = [];
  const realFetch = world.fetch;
  world.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (u.includes('/rest/v1/system_wallets') && method === 'PATCH') order.push('blob');
    if (u.includes('/rest/v1/profiles') && method === 'PATCH') order.push('profile');
    return realFetch(url, init);
  };

  const res = await settle(world, {
    action: 'approve_deposit', depositId: 'DEP-3', userId: USER_ID, userEmail: 'alice@example.com',
    amount: 500, planName: 'Bronze Plan (10% Daily)', dailyRate: 0.1, dailyProfit: 50,
    coin: 'BTC', fundingMethod: 'crypto', isPlan: true, contractId: 'INV-7777-ACT',
    txid: 'TX-3', txType: 'Plan Investment Approved', txDate: 'Dec 6, 2026'
  });

  assert.equal(res.status, 200);
  assert.deepEqual(order, ['blob', 'profile'], 'contract lands before the credit');
  const state = JSON.parse(world.blob.address);
  assert.equal(state.userInvestments[USER_ID][0].id, 'INV-7777-ACT');
  assert.equal(state.userTransactions[USER_ID][0].txid, 'TX-3');
});
