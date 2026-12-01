// Unit tests for server/core.js. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOperation,
  viewFor,
  authorizeAdminUsersRequest,
  mutatePlatformState,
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
