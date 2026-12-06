// Unit tests for server/core.js. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOperation,
  viewFor,
  authorizeAdminUsersRequest,
  mutatePlatformState,
  listAdminUsersWithAuthSync,
  purgeUserEverywhere,
  getServerConfig,
  HttpError
} from '../server/core.js';

const alice = { id: 'aaaaaaaa-0000-0000-0000-000000000001', email: 'alice@example.com', isAdmin: false };
const bob = { id: 'bbbbbbbb-0000-0000-0000-000000000002', email: 'bob@example.com', isAdmin: false };
const admin = { id: 'cccccccc-0000-0000-0000-000000000003', email: 'admin@example.com', isAdmin: true };

const dep = (id, extra = {}) => Object.assign({ id, usdAmount: 100, status: 'Pending' }, extra);

const throwsStatus = (fn, status) =>
  assert.throws(fn, (err) => err instanceof HttpError && err.status === status);

test('two investors adding deposits never erase each other', () => {
  const state = {};
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-1') }, alice);
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-2') }, bob);
  assert.deepEqual(state.platformDeposits.map((d) => d.id).sort(), ['DEP-1', 'DEP-2']);
  assert.deepEqual(state.pendingDeposits, state.platformDeposits);
});

test('an investor cannot approve their own deposit or claim someone else', () => {
  const state = {};
  const rec = applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-1', { status: 'Completed', userId: bob.id }) }, alice);
  assert.equal(rec.status, 'Pending');
  assert.equal(rec.userId, alice.id);
  assert.equal(rec.userEmail, alice.email);
});

test('an investor cannot modify another investor record', () => {
  const state = {};
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-1') }, alice);
  throwsStatus(() => applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-1', { usdAmount: 1 }) }, bob), 403);
});

test('an investor cannot change a record after the desk processed it', () => {
  const state = {};
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-1') }, alice);
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-1', { userId: alice.id, userEmail: alice.email, status: 'Completed' }) }, admin);
  assert.equal(state.platformDeposits[0].status, 'Completed');
  throwsStatus(() => applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-1') }, alice), 409);
});

test('tombstoned records are removed and cannot come back', () => {
  const state = {};
  applyOperation(state, { op: 'upsertWithdrawal', record: dep('WD-1') }, alice);
  applyOperation(state, { op: 'tombstone', category: 'withdrawal', id: 'WD-1' }, admin);
  assert.equal(state.platformWithdrawals.length, 0);
  throwsStatus(() => applyOperation(state, { op: 'upsertWithdrawal', record: dep('WD-1') }, alice), 410);
});

test('verification and tombstones are admin only', () => {
  throwsStatus(() => applyOperation({}, { op: 'setVerification', userId: alice.id, verified: true }, alice), 403);
  throwsStatus(() => applyOperation({}, { op: 'tombstone', category: 'user', id: bob.id }, alice), 403);
});

test('investors can only write their own investments and ledger', () => {
  const state = {};
  throwsStatus(() => applyOperation(state, { op: 'setInvestments', userId: bob.id, investments: [] }, alice), 403);
  applyOperation(state, { op: 'setInvestments', investments: [{ id: 'INV-1' }] }, alice);
  assert.deepEqual(state.userInvestments[alice.id], [{ id: 'INV-1' }]);
  assert.deepEqual(state.userInvestments[alice.email], [{ id: 'INV-1' }]);

  applyOperation(state, { op: 'addTransaction', transaction: { txid: 'T1', type: 'Deposit', date: 'd' } }, alice);
  applyOperation(state, { op: 'addTransaction', transaction: { txid: 'T1', type: 'Deposit', date: 'd' } }, alice);
  assert.equal(state.userTransactions[alice.id].length, 1, 'duplicate ledger entries are collapsed');
});

test('investor view only contains their own data; null means no server copy yet', () => {
  const state = {};
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-A') }, alice);
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-B') }, bob);
  applyOperation(state, { op: 'setInvestments', investments: [{ id: 'INV-A' }] }, alice);

  const va = viewFor(state, alice);
  assert.equal(va.role, 'investor');
  assert.deepEqual(va.deposits.map((d) => d.id), ['DEP-A']);
  assert.deepEqual(va.investments, [{ id: 'INV-A' }]);
  assert.equal(va.transactions, null);
  assert.equal(va.state, undefined, 'investors never receive the full state');

  const vb = viewFor(state, bob);
  assert.equal(vb.investments, null);
  assert.equal(viewFor(state, admin).state, state);
});

test('admin-users: reads and deletes need an admin', () => {
  throwsStatus(() => authorizeAdminUsersRequest('GET', {}, null), 401);
  throwsStatus(() => authorizeAdminUsersRequest('GET', {}, alice), 403);
  throwsStatus(() => authorizeAdminUsersRequest('DELETE', { id: bob.id }, alice), 403);
  assert.deepEqual(authorizeAdminUsersRequest('GET', {}, admin), {});
});

test('admin-users: investors may only edit safe fields on their own row', () => {
  throwsStatus(() => authorizeAdminUsersRequest('PATCH', { id: bob.id, balance: 1 }, alice), 403);
  throwsStatus(() => authorizeAdminUsersRequest('PATCH', { id: alice.id }, null), 401);
  const body = authorizeAdminUsersRequest('PATCH', {
    id: alice.id, balance: 5, phone: '1', is_verified: true, status: 'active', verification_status: 'verified'
  }, alice);
  assert.deepEqual(body, { id: alice.id, balance: 5, phone: '1' });
  const full = { id: bob.id, balance: 9, is_verified: true };
  assert.deepEqual(authorizeAdminUsersRequest('PATCH', full, admin), full);
});

test('admin-users: public sign-up cannot set balance or verification', () => {
  const body = authorizeAdminUsersRequest('POST', {
    action: 'create', email: 'x@example.com', password: 'longenough', balance: 1e6, is_verified: true, status: 'active'
  }, null);
  assert.deepEqual(body, { action: 'create', email: 'x@example.com', password: 'longenough' });
  throwsStatus(() => authorizeAdminUsersRequest('POST', { action: 'create', email: 'x@example.com' }, null), 400);
});

test('missing service key fails closed', () => {
  throwsStatus(() => getServerConfig({}), 500);
});

test('mutatePlatformState retries instead of overwriting a concurrent write', async () => {
  // Fake PostgREST row with compare-and-swap on updated_at.
  let row = { address: JSON.stringify({ platformDeposits: [] }), updated_at: '2026-01-01T00:00:00.000Z' };
  let interfereOnce = true;
  const fakeFetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') {
      return new Response(JSON.stringify([row]), { status: 200 });
    }
    if (method === 'PATCH') {
      if (interfereOnce) {
        // Another device writes between our read and our write.
        interfereOnce = false;
        const other = JSON.parse(row.address);
        other.platformDeposits.unshift({ id: 'DEP-OTHER' });
        row = { address: JSON.stringify(other), updated_at: '2026-01-01T00:00:00.500Z' };
      }
      const expected = decodeURIComponent(/updated_at=eq\.([^&]+)/.exec(url)[1]);
      if (expected !== row.updated_at) return new Response('[]', { status: 200 });
      const body = JSON.parse(init.body);
      row = { address: body.address, updated_at: body.updated_at };
      return new Response(JSON.stringify([row]), { status: 200 });
    }
    throw new Error('unexpected ' + method);
  };

  const cfg = { url: 'http://fake', serviceKey: 'k' };
  await mutatePlatformState(cfg, (s) => applyOperation(s, { op: 'upsertDeposit', record: dep('DEP-MINE') }, alice), fakeFetch);
  const ids = JSON.parse(row.address).platformDeposits.map((d) => d.id).sort();
  assert.deepEqual(ids, ['DEP-MINE', 'DEP-OTHER']);
});

test('listAdminUsersWithAuthSync promotes confirmed emails while preserving manual/bypassed pending users', async () => {
  const confirmedId = 'dddddddd-0000-0000-0000-000000000004';
  const bypassedId = 'eeeeeeee-0000-0000-0000-000000000005';
  const manualId = 'ffffffff-0000-0000-0000-000000000006';

  const profiles = [
    { id: confirmedId, email: 'confirmed@example.com', is_admin: false, is_verified: false, verification_status: 'pending', status: 'pending review' },
    { id: bypassedId, email: 'bypassed@example.com', is_admin: false, is_verified: false, verification_status: 'pending', status: 'pending' },
    { id: manualId, email: 'manual@example.com', is_admin: false, is_verified: false, verification_status: 'pending', status: 'pending' }
  ];
  const authUsers = [
    { id: confirmedId, email: 'confirmed@example.com', email_confirmed_at: '2026-12-02T14:00:00Z', user_metadata: { email_verified: true } },
    { id: bypassedId, email: 'bypassed@example.com', email_confirmed_at: '2026-12-02T14:00:00Z', user_metadata: { email_confirm_bypassed: true } },
    { id: manualId, email: 'manual@example.com', email_confirmed_at: '2026-12-02T14:00:00Z', user_metadata: { manual_verification_override: 'pending' } }
  ];
  let platformRow = { address: JSON.stringify({ userVerifications: { [confirmedId]: false } }), updated_at: '2026-12-02T00:00:00.000Z' };
  const patchedProfiles = [];

  const fakeFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);
    if (u.includes('/rest/v1/profiles') && method === 'GET') {
      return new Response(JSON.stringify(profiles.map((p) => ({ ...p }))), { status: 200 });
    }
    if (u.includes('/auth/v1/admin/users') && method === 'GET') {
      return new Response(JSON.stringify({ users: authUsers }), { status: 200 });
    }
    if (u.includes('/rest/v1/profiles') && method === 'PATCH') {
      const id = decodeURIComponent(/id=eq\.([^&]+)/.exec(u)[1]);
      patchedProfiles.push({ id, body: JSON.parse(init.body) });
      return new Response('[]', { status: 200 });
    }
    if (u.includes('/rest/v1/system_wallets') && method === 'GET') {
      return new Response(JSON.stringify([platformRow]), { status: 200 });
    }
    if (u.includes('/rest/v1/system_wallets') && method === 'PATCH') {
      const b = JSON.parse(init.body);
      platformRow = { address: b.address, updated_at: b.updated_at };
      return new Response(JSON.stringify([platformRow]), { status: 200 });
    }
    throw new Error(`unexpected ${method} ${u}`);
  };

  const result = await listAdminUsersWithAuthSync({ url: 'http://fake', serviceKey: 'k' }, fakeFetch);
  const byId = Object.fromEntries(result.map((u) => [u.id, u]));

  assert.equal(byId[confirmedId].is_verified, true);
  assert.equal(byId[confirmedId].verification_status, 'verified');
  assert.equal(byId[confirmedId].status, 'active');

  assert.equal(byId[bypassedId].is_verified, false);
  assert.equal(byId[bypassedId].verification_status, 'pending');
  assert.equal(byId[manualId].is_verified, false);
  assert.equal(byId[manualId].verification_status, 'pending');

  assert.equal(patchedProfiles.length, 1);
  assert.equal(patchedProfiles[0].id, confirmedId);
  assert.equal(JSON.parse(platformRow.address).userVerifications[confirmedId], true);
});

test('tombstoning a user purges all owned deposits, withdrawals, investments, transactions, and verifications', () => {
  const state = {};
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-A', { contractId: 'INV-A1' }) }, alice);
  applyOperation(state, { op: 'upsertDeposit', record: dep('DEP-B') }, bob);
  applyOperation(state, { op: 'upsertWithdrawal', record: dep('WD-A') }, alice);
  applyOperation(state, { op: 'setInvestments', investments: [{ id: 'INV-A1', status: 'Pending Approval' }] }, alice);
  applyOperation(state, { op: 'addTransaction', transaction: { txid: 'TX-A', type: 'Deposit', date: 'now' } }, alice);
  applyOperation(state, { op: 'setVerification', userId: alice.id, email: alice.email, verified: true }, admin);

  applyOperation(state, { op: 'tombstone', category: 'user', id: alice.id, email: alice.email }, admin);

  assert.deepEqual(state.platformDeposits.map((d) => d.id), ['DEP-B']);
  assert.equal(state.platformWithdrawals.length, 0);
  assert.equal(state.userInvestments[alice.id], undefined);
  assert.equal(state.userInvestments[alice.email], undefined);
  assert.equal(state.userTransactions[alice.id], undefined);
  assert.equal(state.userVerifications[alice.id], undefined);
  assert.equal(state.deletedDeposits.includes('DEP-A'), true);
  assert.equal(state.deletedDeposits.includes('DEP-PLAN-INVA1'), true);
  assert.equal(state.deletedWithdrawals.includes('WD-A'), true);
});

test('purgeUserEverywhere deletes Auth, database tables, queue rows, and PLATFORM_STATE entries', async () => {
  const deletedUrls = [];
  let platformRow = {
    address: JSON.stringify({
      platformDeposits: [{ id: 'DEP-A', userId: alice.id, userEmail: alice.email }],
      pendingDeposits: [{ id: 'DEP-A', userId: alice.id, userEmail: alice.email }],
      platformWithdrawals: [{ id: 'WD-A', userId: alice.id, userEmail: alice.email }],
      userInvestments: { [alice.id]: [{ id: 'INV-A' }] },
      userTransactions: { [alice.id]: [{ txid: 'T-A' }] },
      userVerifications: { [alice.id]: true }
    }),
    updated_at: '2026-12-02T00:00:00.000Z'
  };

  const fakeFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);
    if (method === 'DELETE') {
      deletedUrls.push(u);
      return new Response('', { status: 204 });
    }
    if (u.includes('/rest/v1/system_wallets') && method === 'GET') {
      return new Response(JSON.stringify([platformRow]), { status: 200 });
    }
    if (u.includes('/rest/v1/system_wallets') && method === 'PATCH') {
      const b = JSON.parse(init.body);
      platformRow = { address: b.address, updated_at: b.updated_at };
      return new Response(JSON.stringify([platformRow]), { status: 200 });
    }
    return new Response('[]', { status: 200 });
  };

  const res = await purgeUserEverywhere({ url: 'http://fake', serviceKey: 'k' }, { id: alice.id, email: alice.email }, admin, fakeFetch);
  assert.equal(res.deletedId, alice.id);
  assert.equal(res.deletedEmail, alice.email);

  const requiredTargets = [
    `/auth/v1/admin/users/${alice.id}`,
    `/rest/v1/pending_action_queue?user_id=eq.${alice.id}`,
    `/rest/v1/pending_action_queue?user_email=ilike.${encodeURIComponent(alice.email)}`,
    `/rest/v1/profiles?id=eq.${alice.id}`,
    `/rest/v1/deposits?user_id=eq.${alice.id}`,
    `/rest/v1/investments?user_id=eq.${alice.id}`,
    `/rest/v1/withdrawals?user_id=eq.${alice.id}`,
    `/rest/v1/transactions?user_id=eq.${alice.id}`
  ];
  for (const target of requiredTargets) {
    assert.equal(deletedUrls.some((u) => u.endsWith(target)), true, `expected DELETE ${target}`);
  }

  const finalState = JSON.parse(platformRow.address);
  assert.equal(finalState.platformDeposits.length, 0);
  assert.equal(finalState.platformWithdrawals.length, 0);
  assert.equal(finalState.userInvestments[alice.id], undefined);
  assert.equal(finalState.userVerifications[alice.id], undefined);
  assert.equal(finalState.deletedUsers.includes(alice.id), true);
});

// ---------------------------------------------------------------------------
// Regression: a stale client must never erase rows it has not seen.
// setInvestments / setTransactions merge; deletion is explicit.
// ---------------------------------------------------------------------------

const inv = (id, extra = {}) => Object.assign({ id, planName: 'Gold', amount: 1000, status: 'Active' }, extra);

test('a stale setInvestments cannot delete a contract it never saw', () => {
  const state = {};
  applyOperation(state, { op: 'setInvestments', investments: [inv('INV-1'), inv('INV-2')] }, alice);
  // Second device still holds only INV-1 and pushes its whole array.
  applyOperation(state, { op: 'setInvestments', investments: [inv('INV-1')] }, alice);
  const ids = state.userInvestments[alice.id].map((i) => i.id).sort();
  assert.deepEqual(ids, ['INV-1', 'INV-2']);
});

test('setInvestments upserts fields on an existing contract', () => {
  const state = {};
  applyOperation(state, { op: 'setInvestments', investments: [inv('INV-1', { status: 'Pending Approval' })] }, alice);
  applyOperation(state, { op: 'setInvestments', investments: [inv('INV-1', { status: 'Active', startTimestamp: 123 })] }, alice);
  const row = state.userInvestments[alice.id].find((i) => i.id === 'INV-1');
  assert.equal(row.status, 'Active');
  assert.equal(row.startTimestamp, 123);
  assert.equal(row.amount, 1000, 'untouched fields survive the merge');
  assert.equal(state.userInvestments[alice.id].length, 1);
});

test('removeInvestment is the only way to drop a contract', () => {
  const state = {};
  applyOperation(state, { op: 'setInvestments', investments: [inv('INV-1'), inv('INV-2')] }, alice);
  applyOperation(state, { op: 'removeInvestment', contractId: 'INV-1' }, alice);
  assert.deepEqual(state.userInvestments[alice.id].map((i) => i.id), ['INV-2']);
});

test('removeInvestment requires a contractId and stays scoped to the caller', () => {
  const state = {};
  applyOperation(state, { op: 'setInvestments', investments: [inv('INV-1')] }, alice);
  throwsStatus(() => applyOperation(state, { op: 'removeInvestment' }, alice), 400);
  throwsStatus(() => applyOperation(state, { op: 'removeInvestment', contractId: 'INV-1', userId: bob.id }, alice), 403);
  assert.equal(state.userInvestments[alice.id].length, 1);
});

test('a stale setTransactions cannot erase ledger rows it never saw', () => {
  const state = {};
  const tx = (txid, extra = {}) => Object.assign({ txid, type: 'Deposit', date: 'Jan 1, 2026', amount: '+$100' }, extra);
  applyOperation(state, { op: 'setTransactions', transactions: [tx('TX-1'), tx('TX-2')] }, alice);
  applyOperation(state, { op: 'setTransactions', transactions: [tx('TX-1')] }, alice);
  const ids = state.userTransactions[alice.id].map((t) => t.txid).sort();
  assert.deepEqual(ids, ['TX-1', 'TX-2']);
});

test('setTransactions lets the client status win over the server copy', () => {
  const state = {};
  const tx = (status) => ({ txid: 'TX-1', type: 'Deposit', date: 'Jan 1, 2026', status });
  applyOperation(state, { op: 'setTransactions', transactions: [tx('Pending')] }, alice);
  applyOperation(state, { op: 'setTransactions', transactions: [tx('Completed')] }, alice);
  assert.equal(state.userTransactions[alice.id].length, 1);
  assert.equal(state.userTransactions[alice.id][0].status, 'Completed');
});

test('an empty server copy is authoritative and is not re-seeded from a stale client', () => {
  const state = {};
  applyOperation(state, { op: 'setInvestments', investments: [inv('INV-1')] }, alice);
  applyOperation(state, { op: 'removeInvestment', contractId: 'INV-1' }, alice);
  const view = viewFor(state, alice);
  assert.deepEqual(view.investments, [], 'server reports an empty array, not null');
});
