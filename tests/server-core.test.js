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
import { createFakeDb } from './helpers/fake-db.js';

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

test('getServerConfig always yields a usable db handle', () => {
  const fake = createFakeDb();
  assert.equal(getServerConfig({}, fake.db).db, fake.db, 'an injected db is used as-is');
  // Without an injected handle the module-level pool is used; it must exist.
  assert.ok(getServerConfig({}).db, 'a default db handle is always present');
});

test('mutatePlatformState reads the committed state on every call', async () => {
  const fake = createFakeDb({ platform_state: { platformDeposits: [] } });

  // Sequential writers (the production path: `select ... for update` serialises
  // them) must each see the previous commit, never a stale snapshot.
  await mutatePlatformState(fake.db, (s) => applyOperation(s, { op: 'upsertDeposit', record: dep('DEP-MINE') }, alice));
  await mutatePlatformState(fake.db, (s) => applyOperation(s, { op: 'upsertDeposit', record: dep('DEP-OTHER') }, bob));

  const ids = fake.platformState.platformDeposits.map((d) => d.id).sort();
  assert.deepEqual(ids, ['DEP-MINE', 'DEP-OTHER']);
  assert.equal(fake.platformVersion, 3, 'one insert plus two version bumps');
});

test('a mutator that throws leaves the stored state untouched', async () => {
  const fake = createFakeDb({ platform_state: { platformDeposits: [{ id: 'DEP-KEEP' }] } });
  await assert.rejects(
    mutatePlatformState(fake.db, (s) => {
      s.platformDeposits.push({ id: 'DEP-GHOST' });
      throw new Error('boom');
    }),
    /boom/
  );
  assert.deepEqual(fake.platformState.platformDeposits.map((d) => d.id), ['DEP-KEEP']);
});

test('listAdminUsersWithAuthSync promotes a verified user whose status is still pending', async () => {
  const confirmedId = 'dddddddd-0000-0000-0000-000000000004';
  const pendingId = 'eeeeeeee-0000-0000-0000-000000000005';
  const adminId = 'ffffffff-0000-0000-0000-000000000006';

  const fake = createFakeDb({
    users: [
      { id: confirmedId, email: 'confirmed@example.com', is_admin: false, is_verified: true, verification_status: 'verified', status: 'pending review' },
      { id: pendingId, email: 'pending@example.com', is_admin: false, is_verified: false, verification_status: 'pending', status: 'pending' },
      { id: adminId, email: 'admin@example.com', is_admin: true, is_verified: true, verification_status: 'verified', status: 'pending' }
    ]
  });

  const result = await listAdminUsersWithAuthSync(fake.db);
  const byId = Object.fromEntries(result.map((u) => [u.id, u]));

  assert.equal(byId[confirmedId].status, 'active', 'a verified user is promoted out of pending');
  assert.equal(byId[pendingId].status, 'pending', 'an unverified user is left alone');
  assert.equal(byId[adminId].status, 'pending', 'administrators are never rewritten');

  const stored = fake.tables.users.find((u) => u.id === confirmedId);
  assert.equal(stored.status, 'active', 'the promotion is persisted');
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

test('purgeUserEverywhere deletes the user, every owned row, and the PLATFORM_STATE entries', async () => {
  const fake = createFakeDb({
    users: [
      { id: alice.id, email: alice.email, is_admin: false, is_verified: true, verification_status: 'verified', status: 'active' },
      { id: bob.id, email: bob.email, is_admin: false, is_verified: true, verification_status: 'verified', status: 'active' }
    ],
    pending_action_queue: [
      { id: 'DEP-A', user_id: alice.id, user_email: alice.email, status: 'Pending' },
      { id: 'DEP-B', user_id: bob.id, user_email: bob.email, status: 'Pending' }
    ],
    investments: [{ user_id: alice.id, contract_ref: 'INV-A' }, { user_id: bob.id, contract_ref: 'INV-B' }],
    transactions: [{ user_id: alice.id, type: 'deposit' }, { user_id: bob.id, type: 'deposit' }],
    deposits: [{ user_id: alice.id, id: 'DEP-A' }],
    withdrawals: [{ user_id: alice.id, withdrawal_ref: 'WD-A' }],
    platform_state: {
      platformDeposits: [
        { id: 'DEP-A', userId: alice.id, userEmail: alice.email },
        { id: 'DEP-B', userId: bob.id, userEmail: bob.email }
      ],
      pendingDeposits: [
        { id: 'DEP-A', userId: alice.id, userEmail: alice.email },
        { id: 'DEP-B', userId: bob.id, userEmail: bob.email }
      ],
      platformWithdrawals: [{ id: 'WD-A', userId: alice.id, userEmail: alice.email }],
      userInvestments: { [alice.id]: [{ id: 'INV-A' }], [bob.id]: [{ id: 'INV-B' }] },
      userTransactions: { [alice.id]: [{ txid: 'T-A' }], [bob.id]: [{ txid: 'T-B' }] },
      userVerifications: { [alice.id]: true, [bob.id]: true }
    }
  });

  const res = await purgeUserEverywhere(fake.db, { id: alice.id, email: alice.email }, admin);
  assert.equal(res.deletedId, alice.id);
  assert.equal(res.deletedEmail, alice.email);

  assert.equal(fake.tables.users.some((u) => u.id === alice.id), false, 'the user row is gone');
  assert.equal(fake.tables.users.some((u) => u.id === bob.id), true, 'other users survive');
  assert.equal(fake.tables.pending_action_queue.some((r) => r.user_id === alice.id), false);
  assert.equal(fake.tables.pending_action_queue.some((r) => r.user_id === bob.id), true);
  assert.equal(fake.tables.investments.some((r) => r.user_id === alice.id), false);
  assert.equal(fake.tables.transactions.some((r) => r.user_id === alice.id), false);
  assert.equal(fake.tables.deposits.length, 0);
  assert.equal(fake.tables.withdrawals.length, 0);

  const finalState = fake.platformState;
  assert.deepEqual(finalState.platformDeposits.map((d) => d.id), ['DEP-B']);
  assert.equal(finalState.platformWithdrawals.length, 0);
  assert.equal(finalState.userInvestments[alice.id], undefined);
  assert.equal(finalState.userInvestments[bob.id][0].id, 'INV-B');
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
