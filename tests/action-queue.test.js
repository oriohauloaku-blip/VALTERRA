// Unit tests for Pending Action Queue and Cross-Device Synchronization
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOperation,
  viewFor,
  authorizeAdminUsersRequest,
  HttpError
} from '../server/core.js';

const alice = { id: 'aaaaaaaa-0000-0000-0000-000000000001', email: 'alice@example.com', isAdmin: false };
const bob = { id: 'bbbbbbbb-0000-0000-0000-000000000002', email: 'bob@example.com', isAdmin: false };
const admin = { id: 'cccccccc-0000-0000-0000-000000000003', email: 'admin@example.com', isAdmin: true };

const throwsStatus = (fn, status) =>
  assert.throws(fn, (err) => err instanceof HttpError && err.status === status);

test('Pending Action Queue: formatQueueItem mapping handles deposits and withdrawals correctly', () => {
  // Simulates formatQueueItem from js/admin-service.js
  const formatQueueItem = (raw, type) => {
    const isDep = type === 'deposit';
    const amountVal = Number(raw.amount || raw.usdAmount || 0);
    return {
      id: raw.id,
      item_type: isDep ? 'deposit' : 'withdrawal',
      user_id: raw.userId || raw.user_id || 'anonymous',
      user_name: raw.userName || raw.user_name || 'Anonymous Investor',
      user_email: raw.userEmail || raw.email || raw.user_email || 'unknown@example.com',
      amount: amountVal,
      currency: 'USD',
      payment_method: raw.network || raw.method || raw.cryptoSymbol || raw.asset || 'USDT',
      destination_address: raw.destinationAddress || raw.walletAddress || raw.address || null,
      tx_hash: raw.txHash || raw.transactionHash || raw.hash || null,
      plan_name: raw.planName || raw.contractId || null,
      status: String(raw.status || 'Pending').toLowerCase(),
      created_at: raw.createdAt || raw.date || new Date().toISOString()
    };
  };

  const depRaw = {
    id: 'DEP-ALLOC-1001',
    userId: alice.id,
    userEmail: alice.email,
    userName: 'Alice Investor',
    amount: 5000,
    network: 'TRC20 (USDT)',
    txHash: '0xabc123',
    planName: 'Enterprise Growth',
    status: 'Pending'
  };

  const qItem = formatQueueItem(depRaw, 'deposit');
  assert.equal(qItem.id, 'DEP-ALLOC-1001');
  assert.equal(qItem.item_type, 'deposit');
  assert.equal(qItem.amount, 5000);
  assert.equal(qItem.payment_method, 'TRC20 (USDT)');
  assert.equal(qItem.tx_hash, '0xabc123');
  assert.equal(qItem.status, 'pending');

  const wdRaw = {
    id: 'WD-9999',
    userId: bob.id,
    userEmail: bob.email,
    amount: 1200,
    destinationAddress: '0xRecipientAddress',
    status: 'Pending'
  };
  const wdItem = formatQueueItem(wdRaw, 'withdrawal');
  assert.equal(wdItem.id, 'WD-9999');
  assert.equal(wdItem.item_type, 'withdrawal');
  assert.equal(wdItem.destination_address, '0xRecipientAddress');
  assert.equal(wdItem.amount, 1200);
});

test('Pending Action Queue: reset action removes pending items from PLATFORM_STATE while preserving completed records', () => {
  const state = {
    platformDeposits: [
      { id: 'DEP-1', userId: alice.id, status: 'Pending', usdAmount: 100 },
      { id: 'DEP-2', userId: bob.id, status: 'Completed', usdAmount: 250 },
      { id: 'DEP-3', userId: alice.id, status: 'Rejected', usdAmount: 50 }
    ],
    platformWithdrawals: [
      { id: 'WD-1', userId: alice.id, status: 'Pending', usdAmount: 75 },
      { id: 'WD-2', userId: bob.id, status: 'Approved', usdAmount: 300 }
    ]
  };

  // Simulating reset_pending_queue mutator on PLATFORM_STATE
  const isNotPending = (r) => r && String(r.status || '').toLowerCase() !== 'pending';
  state.platformDeposits = state.platformDeposits.filter(isNotPending);
  state.pendingDeposits = state.platformDeposits;
  state.platformWithdrawals = state.platformWithdrawals.filter(isNotPending);
  state.pendingWithdrawals = state.platformWithdrawals;

  assert.equal(state.platformDeposits.length, 2);
  assert.deepEqual(state.platformDeposits.map((d) => d.id), ['DEP-2', 'DEP-3']);
  assert.equal(state.platformWithdrawals.length, 1);
  assert.deepEqual(state.platformWithdrawals.map((w) => w.id), ['WD-2']);
});

test('Pending Action Queue: outbox tracking retains optimistic local items until confirmed by server', () => {
  // Simulates mergeServerRecords with outbox keepIds
  const outbox = new Map();
  outbox.set('DEP-LOCAL-1', { id: 'DEP-LOCAL-1', status: 'Pending', usdAmount: 500 });

  const serverRecords = [
    { id: 'DEP-SERVER-1', status: 'Completed', usdAmount: 1000 }
  ];
  const deletedIds = new Set();

  const merge = (localMap, serverList, tombstones) => {
    const merged = new Map();
    // 1. Keep unconfirmed outbox items
    for (const [id, rec] of localMap) {
      if (!tombstones.has(id)) {
        merged.set(id, rec);
      }
    }
    // 2. Add or overwrite with server records
    for (const rec of serverList) {
      if (rec && rec.id && !tombstones.has(rec.id)) {
        merged.set(rec.id, rec);
        // Server has acknowledged it, can be evicted from outbox
        localMap.delete(rec.id);
      }
    }
    return Array.from(merged.values());
  };

  const pass1 = merge(outbox, serverRecords, deletedIds);
  // Both local pending item and server record exist
  assert.equal(pass1.length, 2);
  assert.equal(outbox.has('DEP-LOCAL-1'), true);

  // When server later returns DEP-LOCAL-1
  const serverUpdate = [
    { id: 'DEP-SERVER-1', status: 'Completed', usdAmount: 1000 },
    { id: 'DEP-LOCAL-1', status: 'Completed', usdAmount: 500 }
  ];
  const pass2 = merge(outbox, serverUpdate, deletedIds);
  assert.equal(pass2.length, 2);
  assert.equal(outbox.has('DEP-LOCAL-1'), false); // outbox was evicted
  assert.equal(pass2.find((r) => r.id === 'DEP-LOCAL-1').status, 'Completed');
});

test('Pending Action Queue: tombstoned item is purged and never revived by outbox', () => {
  const state = {};
  applyOperation(state, { op: 'upsertDeposit', record: { id: 'DEP-TOMB', usdAmount: 50, status: 'Pending' } }, alice);
  applyOperation(state, { op: 'tombstone', category: 'deposit', id: 'DEP-TOMB' }, admin);

  assert.equal(state.platformDeposits.length, 0);
  assert.equal(state.deletedDeposits.includes('DEP-TOMB'), true);

  // Attempting to re-upsert deleted item from local outbox fails
  throwsStatus(() => {
    applyOperation(state, { op: 'upsertDeposit', record: { id: 'DEP-TOMB', usdAmount: 50, status: 'Pending' } }, alice);
  }, 410);
});

test('Pending Action Queue: admin endpoint authorization guards against unauthorized manipulation', () => {
  // Investors cannot perform arbitrary action queue resets or deletes via admin-users
  throwsStatus(() => {
    authorizeAdminUsersRequest('POST', { action: 'reset_pending_queue' }, alice);
  }, 403);

  throwsStatus(() => {
    authorizeAdminUsersRequest('POST', { action: 'delete_pending_queue_item', id: 'DEP-1' }, alice);
  }, 403);

  throwsStatus(() => {
    authorizeAdminUsersRequest('GET', null, alice);
  }, 403);

  throwsStatus(() => {
    authorizeAdminUsersRequest('DELETE', { id: 'DEP-1' }, alice);
  }, 403);

  // Admin caller is allowed
  const adminReset = authorizeAdminUsersRequest('POST', { action: 'reset_pending_queue' }, admin);
  assert.equal(adminReset.action, 'reset_pending_queue');

  const adminDelete = authorizeAdminUsersRequest('POST', { action: 'delete_pending_queue_item', id: 'DEP-1' }, admin);
  assert.equal(adminDelete.action, 'delete_pending_queue_item');
});
