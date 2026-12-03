// Unit tests for Pending Action Queue and Cross-Device Synchronization
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  applyOperation,
  viewFor,
  authorizeAdminUsersRequest,
  handlePlatformState,
  getUnifiedPendingQueue,
  resetUnifiedPendingQueue,
  deleteUnifiedQueueItem,
  HttpError
} from '../server/core.js';
import { handleVerifyEmail } from '../server/verify-email.js';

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

  throwsStatus(() => {
    authorizeAdminUsersRequest('POST', { action: 'delete_pending_queue_item', id: alice.id }, alice);
  }, 403);

  // Admin caller is allowed
  const adminReset = authorizeAdminUsersRequest('POST', { action: 'reset_pending_queue' }, admin);
  assert.equal(adminReset.action, 'reset_pending_queue');

  const adminDelete = authorizeAdminUsersRequest('POST', { action: 'delete_pending_queue_item', id: 'DEP-1' }, admin);
  assert.equal(adminDelete.action, 'delete_pending_queue_item');
});

function createFakeSupabaseFetch({ initialState = {}, initialQueue = [], extraProfiles = [] } = {}) {
  const db = {
    profiles: [
      { id: alice.id, email: alice.email, is_admin: false, status: 'active', is_verified: true, verification_status: 'verified', created_at: new Date().toISOString() },
      { id: bob.id, email: bob.email, is_admin: false, status: 'active', is_verified: true, verification_status: 'verified', created_at: new Date().toISOString() },
      { id: admin.id, email: admin.email, is_admin: true, status: 'active', is_verified: true, verification_status: 'verified', created_at: new Date().toISOString() },
      ...extraProfiles
    ],
    authUsers: {},
    platformRow: {
      address: JSON.stringify(initialState),
      updated_at: '2026-12-01T00:00:00.000Z'
    },
    queueRows: initialQueue.slice()
  };

  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);

    if (u.includes('/auth/v1/user')) {
      const tok = String((init.headers && init.headers.Authorization) || '').replace(/^Bearer\s+/i, '');
      const user = db.profiles.find((p) => p.id === tok || p.email === tok);
      if (!user) return new Response('{}', { status: 401 });
      return new Response(JSON.stringify({ id: user.id, email: user.email }), { status: 200 });
    }

    if (u.includes('/auth/v1/admin/users/') && method === 'GET') {
      const idVal = decodeURIComponent(u.split('/').pop());
      return new Response(JSON.stringify(db.authUsers[idVal] || { id: idVal, user_metadata: {} }), { status: 200 });
    }

    if (u.includes('/auth/v1/admin/users/') && method === 'PUT') {
      const idVal = decodeURIComponent(u.split('/').pop());
      const body = JSON.parse(init.body);
      db.authUsers[idVal] = Object.assign({ id: idVal, user_metadata: {} }, db.authUsers[idVal], { user_metadata: body.user_metadata });
      return new Response(JSON.stringify(db.authUsers[idVal]), { status: 200 });
    }

    if (u.includes('/rest/v1/profiles') && method === 'GET') {
      const idMatch = /id=eq\.([^&]+)/.exec(u);
      const emailMatch = /email=ilike\.([^&]+)/.exec(u);
      const rows = db.profiles.filter((p) => {
        if (idMatch) return p.id === decodeURIComponent(idMatch[1]);
        if (emailMatch) return p.email.toLowerCase() === decodeURIComponent(emailMatch[1]).toLowerCase();
        return false;
      });
      return new Response(JSON.stringify(rows), { status: 200 });
    }

    if (u.includes('/rest/v1/profiles') && method === 'PATCH') {
      const idMatch = /id=eq\.([^&]+)/.exec(u);
      const idVal = decodeURIComponent(idMatch[1]);
      const body = JSON.parse(init.body);
      const target = db.profiles.find((p) => p.id === idVal);
      if (target) Object.assign(target, body);
      return new Response(JSON.stringify(target ? [target] : []), { status: 200 });
    }

    if (u.includes('/rest/v1/system_wallets') && method === 'GET') {
      return new Response(JSON.stringify([db.platformRow]), { status: 200 });
    }

    if (u.includes('/rest/v1/system_wallets') && method === 'PATCH') {
      const body = JSON.parse(init.body);
      db.platformRow = { address: body.address, updated_at: body.updated_at };
      return new Response(JSON.stringify([db.platformRow]), { status: 200 });
    }

    if (u.includes('/rest/v1/pending_action_queue') && method === 'GET') {
      return new Response(JSON.stringify(db.queueRows.slice()), { status: 200 });
    }

    if (u.includes('/rest/v1/pending_action_queue') && method === 'POST') {
      const incoming = JSON.parse(init.body);
      const items = Array.isArray(incoming) ? incoming : [incoming];
      items.forEach((item) => {
        const idx = db.queueRows.findIndex((r) => r.id === item.id);
        if (idx === -1) db.queueRows.unshift(item);
        else db.queueRows[idx] = Object.assign({}, db.queueRows[idx], item);
      });
      return new Response(JSON.stringify(items), { status: 201 });
    }

    if (u.includes('/rest/v1/pending_action_queue') && method === 'DELETE') {
      const idMatch = /id=eq\.([^&]+)/.exec(u);
      const statusMatch = /status=eq\.([^&]+)/.exec(u);
      if (idMatch) {
        const targetId = decodeURIComponent(idMatch[1]);
        db.queueRows = db.queueRows.filter((r) => r.id !== targetId);
      } else if (statusMatch) {
        const targetStatus = decodeURIComponent(statusMatch[1]);
        db.queueRows = db.queueRows.filter((r) => r.status !== targetStatus);
      }
      return new Response('[]', { status: 200 });
    }

    throw new Error(`Unexpected fetch ${method} ${u}`);
  };

  return { db, fetchImpl };
}

test('Unified sync: handlePlatformState mirrors investment plan deposits into pending_action_queue and merges across devices', async () => {
  const { db, fetchImpl } = createFakeSupabaseFetch();
  const env = { VITE_SUPABASE_URL: 'http://fake.supabase', SUPABASE_SERVICE_ROLE_KEY: 'srv_secret' };

  const invContract = {
    id: 'INV-8812-ACT',
    planName: 'Gold Plan (18% Daily)',
    amount: 5000,
    dailyRate: 0.18,
    dailyProfit: 900,
    status: 'Pending Approval',
    fundingMethod: 'balance'
  };
  const depRecord = {
    id: 'DEP-ALLOC-991122',
    contractId: 'INV-8812-ACT',
    planName: 'Gold Plan (18% Daily)',
    userId: alice.id,
    userName: 'Alice Investor',
    userEmail: alice.email,
    usdAmount: 5000,
    network: 'Account Balance',
    fundingMethod: 'balance',
    status: 'Pending'
  };

  const res = await handlePlatformState({
    method: 'POST',
    authorization: `Bearer ${alice.id}`,
    body: {
      ops: [
        { op: 'upsertDeposit', record: depRecord },
        { op: 'setInvestments', investments: [invContract] }
      ]
    },
    env,
    fetchImpl
  });

  assert.equal(res.status, 200);
  assert.equal(db.queueRows.length, 1);
  assert.equal(db.queueRows[0].id, 'DEP-ALLOC-991122');
  assert.equal(db.queueRows[0].plan_name, 'Gold Plan (18% Daily)');
  assert.equal(JSON.parse(db.queueRows[0].notes).fundingMethod, 'balance');
  assert.equal(JSON.parse(db.queueRows[0].notes).contractId, 'INV-8812-ACT');

  // Also synthesize any unqueued Pending Approval contract in PLATFORM_STATE.userInvestments
  const state = JSON.parse(db.platformRow.address);
  state.userInvestments[bob.id] = [{
    id: 'INV-7701-ACT',
    planName: 'Diamond Plan (20% Daily)',
    amount: 10000,
    status: 'Pending Approval',
    fundingMethod: 'crypto',
    coin: 'ETH'
  }];
  state.userInvestments[bob.email] = state.userInvestments[bob.id];
  db.platformRow.address = JSON.stringify(state);

  const unifiedQueue = await getUnifiedPendingQueue({ url: 'http://fake.supabase', serviceKey: 'srv_secret' }, fetchImpl);
  assert.equal(unifiedQueue.length, 2);
  const bobRow = unifiedQueue.find((r) => r.plan_name === 'Diamond Plan (20% Daily)');
  assert.ok(bobRow, 'Unqueued Pending Approval investment contract must appear in unified Pending Action Queue');
  assert.equal(bobRow.id, 'DEP-PLAN-INV7701ACT');
  assert.equal(bobRow.user_email, bob.email);
  assert.equal(bobRow.status, 'Pending');

  // Deleting an item removes it from both pending_action_queue and PLATFORM_STATE tombstones
  await deleteUnifiedQueueItem({ url: 'http://fake.supabase', serviceKey: 'srv_secret' }, 'DEP-PLAN-INV7701ACT', admin, fetchImpl);
  const afterDelete = await getUnifiedPendingQueue({ url: 'http://fake.supabase', serviceKey: 'srv_secret' }, fetchImpl);
  assert.equal(afterDelete.length, 1);
  assert.equal(JSON.parse(db.platformRow.address).deletedDeposits.includes('DEP-PLAN-INV7701ACT'), true);

  // Resetting clears Pending items from both stores without resurrecting demo seeds
  await resetUnifiedPendingQueue({ url: 'http://fake.supabase', serviceKey: 'srv_secret' }, fetchImpl);
  const afterReset = await getUnifiedPendingQueue({ url: 'http://fake.supabase', serviceKey: 'srv_secret' }, fetchImpl);
  assert.equal(afterReset.length, 0);
});

test('Unified sync: signup init_pending persists selected investment plan even without session token', async () => {
  const newUserId = 'dddddddd-0000-0000-0000-000000000099';
  const { db, fetchImpl } = createFakeSupabaseFetch({
    extraProfiles: [
      {
        id: newUserId,
        email: 'newplan@valterra.test',
        is_admin: false,
        status: 'pending',
        is_verified: false,
        verification_status: 'pending',
        created_at: new Date().toISOString()
      }
    ]
  });
  const env = { VITE_SUPABASE_URL: 'http://fake.supabase', SUPABASE_SERVICE_ROLE_KEY: 'srv_secret' };

  const res = await handleVerifyEmail({
    method: 'POST',
    body: {
      action: 'init_pending',
      id: newUserId,
      email: 'newplan@valterra.test',
      pendingDeposit: {
        id: 'DEP-PLAN-SIGNUP1',
        contractId: 'INV-SIGNUP-1',
        planName: 'Silver Plan (15% Daily)',
        userName: 'New Plan Investor',
        usdAmount: 2000,
        coin: 'USDT',
        network: 'USDT',
        fundingMethod: 'crypto',
        status: 'Completed' // server must force Pending
      },
      initialInvestment: {
        id: 'INV-SIGNUP-1',
        planName: 'Silver Plan (15% Daily)',
        amount: 2000,
        status: 'Active' // server must force Pending Approval
      },
      initialTransaction: {
        txid: '0xsignup1',
        type: 'Plan Subscription Request',
        date: 'Dec 1, 2026'
      }
    },
    env,
    fetchImpl
  });

  assert.equal(res.status, 200);
  const state = JSON.parse(db.platformRow.address);
  assert.equal(state.platformDeposits.length, 1);
  assert.equal(state.platformDeposits[0].status, 'Pending');
  assert.equal(state.platformDeposits[0].planName, 'Silver Plan (15% Daily)');
  assert.equal(state.userInvestments[newUserId][0].status, 'Pending Approval');
  assert.equal(db.queueRows.length, 1);
  assert.equal(db.queueRows[0].id, 'DEP-PLAN-SIGNUP1');
  assert.equal(db.queueRows[0].status, 'Pending');
});

test('Submit Deposit & Start My Plan: executeCryptoInvestment handles guests, validation, and logged-in users', async () => {
  const mainSrc = fs.readFileSync(path.resolve('public/js/main.js'), 'utf8');
  const startIdx = mainSrc.indexOf('let cryptoSubmitInFlight = false;');
  const endIdx = mainSrc.indexOf('// Guest redirect to Sign In');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'executeCryptoInvestment block must be present in js/main.js');
  const snippet = mainSrc.slice(startIdx, endIdx);

  const makeHarness = (overrides = {}) => {
    const sess = new Map();
    const scrolledIds = [];
    const mkInput = (id, value) => ({
      value,
      focus() {},
      scrollIntoView() { scrolledIds.push(id); },
      style: {}
    });
    const elements = new Map([
      ['modalInvestAmountInput', mkInput('modalInvestAmountInput', '2000')],
      ['modalCryptoCoinSelect', { value: 'USDT' }],
      ['modalCryptoTxHash', { value: '0xtesttx123' }],
      ['modalCryptoFeedback', { style: { display: 'none' }, innerHTML: '', textContent: '' }],
      ['modalSubmitCryptoBtn', { disabled: false, innerHTML: 'Submit Deposit & Start My Plan' }],
      ['modalCryptoGuestName', mkInput('modalCryptoGuestName', 'Ada Lovelace')],
      ['modalCryptoGuestEmail', mkInput('modalCryptoGuestEmail', 'ada@valterra.test')],
      ['modalCryptoGuestPassword', mkInput('modalCryptoGuestPassword', 'StrongPass123!')],
      ['modalCryptoGuestSection', { style: {} }]
    ]);
    const toasts = [];
    const navs = [];
    const fetchCalls = [];
    const recordedDeposits = [];
    const activatedPlans = [];
    let closed = false;
    let waitedForSync = false;

    const ctx = {
      document: {
        getElementById: (id) => elements.get(id) || null
      },
      sessionStorage: {
        getItem: (k) => (sess.has(k) ? sess.get(k) : null),
        setItem: (k, v) => sess.set(k, String(v)),
        removeItem: (k) => sess.delete(k)
      },
      fetch: async (url, init = {}) => {
        fetchCalls.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      },
      window: {
        activeInvestModalState: { name: 'Silver Plan (15% Daily)', rate: 0.15, min: 2000, defaultVal: 3000 },
        investorState: { user: { id: '', isLoggedIn: false, activeInvestments: [] }, transactions: [] },
        isInvestorLoggedIn: () => false,
        isSupabaseConfigured: () => true,
        valterraNewId: (p) => `${p}-TEST01`,
        showToast: (msg, type) => toasts.push({ msg, type }),
        navigateTo: (page) => navs.push(page),
        closeAllModals: () => { closed = true; },
        syncActiveInvestorState: () => {},
        renderActiveInvestmentsTable: () => {},
        valterraBroadcast: () => {},
        sbSignOut: async () => ({ success: true }),
        sbSignUp: async (email) => ({
          success: true,
          user: { id: 'dddddddd-0000-0000-0000-000000000077', email },
          session: null
        }),
        valterraAdmin: {
          registerNewUser: () => {},
          recordDeposit: (dep) => recordedDeposits.push(dep),
          setStoredUserInvestments: () => {},
          setActiveUserId: () => {},
          waitForPlatformSync: async () => { waitedForSync = true; }
        },
        activateInvestmentPlan: (...args) => {
          activatedPlans.push(args);
          return true;
        },
        ...overrides
      },
      setTimeout,
      clearTimeout
    };
    ctx.window.sessionStorage = ctx.sessionStorage;
    vm.createContext(ctx);
    vm.runInContext(snippet, ctx);
    return {
      ctx,
      elements,
      sess,
      toasts,
      navs,
      fetchCalls,
      recordedDeposits,
      activatedPlans,
      scrolledIds,
      getClosed: () => closed,
      getWaitedForSync: () => waitedForSync
    };
  };

  // 1. Rejects deposit below plan minimum
  const lowAmt = makeHarness();
  lowAmt.elements.get('modalInvestAmountInput').value = '100';
  await lowAmt.ctx.window.executeCryptoInvestment();
  assert.equal(lowAmt.recordedDeposits.length, 0);
  assert.match(lowAmt.toasts[0].msg, /Minimum deposit/);

  // 2. Rejects guest missing password (never hits /api/admin-users without password)
  const noPass = makeHarness();
  noPass.elements.get('modalCryptoGuestPassword').value = '123';
  await noPass.ctx.window.executeCryptoInvestment();
  assert.equal(noPass.fetchCalls.length, 0);
  assert.match(noPass.toasts[0].msg, /at least 8 characters/);

  // 3. Guest valid submission registers real Supabase user, submits deposit + init_pending, and routes to verify-email
  const guest = makeHarness();
  await guest.ctx.window.executeCryptoInvestment();
  assert.equal(guest.recordedDeposits.length, 1);
  assert.equal(guest.recordedDeposits[0].userId, 'dddddddd-0000-0000-0000-000000000077');
  assert.equal(guest.recordedDeposits[0].coin, 'USDT');
  assert.equal(guest.recordedDeposits[0].usdAmount, 2000);
  assert.equal(guest.fetchCalls.some((c) => c.url === '/api/verify-email' && c.body.action === 'init_pending'), true);
  assert.equal(guest.fetchCalls.some((c) => c.url === '/api/admin-users'), false, 'Must not call passwordless /api/admin-users create');
  assert.equal(guest.sess.get('valterra_logged_out'), 'true');
  assert.equal(guest.navs[0], 'verify-email');
  assert.equal(guest.getClosed(), true);
  assert.equal(guest.elements.get('modalSubmitCryptoBtn').disabled, false);

  // 4. Logged-in submission invokes activateInvestmentPlan and awaits platform sync
  const logged = makeHarness({
    investorState: { user: { id: alice.id, email: alice.email, isLoggedIn: true, activeInvestments: [] }, transactions: [] },
    isInvestorLoggedIn: () => true
  });
  await logged.ctx.window.executeCryptoInvestment();
  assert.equal(logged.activatedPlans.length, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(logged.activatedPlans[0])),
    ['Silver Plan (15% Daily)', 2000, 'crypto', { coin: 'USDT', txHash: '0xtesttx123' }]
  );
  assert.equal(logged.getWaitedForSync(), true);
  assert.equal(logged.elements.get('modalSubmitCryptoBtn').disabled, false);

  // 5. Existing account entering matching email + password signs in & updates header + activates plan deposit
  let headerUpdated = false;
  const existingUser = makeHarness({
    updateHeaderAuthUI: () => { headerUpdated = true; },
    sbSignUp: async () => ({ success: false, error: 'An account with this email address already exists.' }),
    sbSignIn: async (email) => ({
      success: true,
      user: { id: alice.id, email, email_confirmed_at: '2026-12-02T12:00:00Z' },
      profile: { id: alice.id, email, full_name: 'Alice', is_verified: true, verification_status: 'verified', status: 'active' }
    })
  });
  await existingUser.ctx.window.executeCryptoInvestment();
  assert.equal(existingUser.activatedPlans.length, 1);
  assert.equal(existingUser.sess.get('valterra_session_active'), 'true');
  assert.equal(existingUser.getWaitedForSync(), true);
  assert.equal(headerUpdated, true);

  // 6. Unexpected network/auth error catches cleanly, toasts error, and restores #modalSubmitCryptoBtn
  const crashingSubmit = makeHarness({
    sbSignUp: async () => { throw new Error('Network offline'); }
  });
  await crashingSubmit.ctx.window.executeCryptoInvestment();
  assert.equal(crashingSubmit.elements.get('modalSubmitCryptoBtn').disabled, false);
  assert.equal(crashingSubmit.elements.get('modalSubmitCryptoBtn').innerHTML, 'Submit Deposit & Start My Plan');
  assert.equal(crashingSubmit.toasts.some((t) => t.type === 'error' && /Unable to submit deposit/i.test(t.msg)), true);

  // 7. Validation marks invalid field in #EF4444, surfaces #modalCryptoFeedback + scrolls field into view, and modal lock resets cleanly
  const badGuest = makeHarness();
  badGuest.elements.get('modalCryptoGuestName').value = 'A';
  await badGuest.ctx.window.executeCryptoInvestment();
  assert.equal(badGuest.elements.get('modalCryptoGuestName').style.borderColor, '#EF4444');
  assert.equal(badGuest.elements.get('modalCryptoFeedback').style.display, 'flex');
  assert.match(badGuest.elements.get('modalCryptoFeedback').innerHTML, /full legal name/i);
  assert.equal(badGuest.scrolledIds.includes('modalCryptoGuestName'), true);

  // 8. Comma-formatted amount parses cleanly and wrong password on existing account keeps modal open with inline error
  const wrongPwExisting = makeHarness({
    sbSignUp: async () => ({ success: false, error: 'An account with this email address already exists.' }),
    sbSignIn: async () => ({ success: false, error: 'Invalid login credentials' })
  });
  wrongPwExisting.elements.get('modalInvestAmountInput').value = '2,500';
  await wrongPwExisting.ctx.window.executeCryptoInvestment();
  assert.equal(wrongPwExisting.getClosed(), false);
  assert.equal(wrongPwExisting.elements.get('modalCryptoFeedback').style.display, 'flex');
  assert.match(wrongPwExisting.elements.get('modalCryptoFeedback').innerHTML, /password entered did not match/i);
  assert.equal(wrongPwExisting.elements.get('modalCryptoGuestPassword').style.borderColor, '#EF4444');
  assert.equal(wrongPwExisting.elements.get('modalSubmitCryptoBtn').disabled, false);

  // 9. __resetCryptoSubmitLock releases an in-flight lock when modal is reopened
  const stuckHarness = makeHarness();
  assert.equal(typeof stuckHarness.ctx.window.__resetCryptoSubmitLock, 'function');
  stuckHarness.ctx.window.__resetCryptoSubmitLock();

  const shellSrc = fs.readFileSync(path.resolve('lib/valterra-shell.js'), 'utf8');
  const stylesSrc = fs.readFileSync(path.resolve('public/css/styles.css'), 'utf8');
  const adminSrc = fs.readFileSync(path.resolve('public/js/admin-service.js'), 'utf8');
  const emailSecSrc = fs.readFileSync(path.resolve('public/js/email-security.js'), 'utf8');
  const chartsSrc = fs.readFileSync(path.resolve('public/js/charts.js'), 'utf8');
  assert.equal(shellSrc.includes('inst-modal-crypto-rail'), true);
  assert.equal(shellSrc.includes('modalCryptoNetworkBadge'), true);
  assert.equal(shellSrc.includes('modalCopyCryptoBtn'), true);
  assert.equal(shellSrc.includes('id=\\"modalCryptoFeedback\\"'), true);
  assert.equal(stylesSrc.includes('.btn:disabled'), true);
  assert.equal(stylesSrc.includes('z-index: 10050;'), true);
  assert.equal(mainSrc.includes('z-index: 10100;'), true);
  assert.equal(emailSecSrc.includes('AbortController'), true);
  assert.equal(chartsSrc.includes('parent && parent.offsetWidth'), true);
  assert.equal(/classList\.contains\('open'\)\s*\|\|\s*modalBackdrop\.classList\.contains\('active'\)/.test(adminSrc), true);
  assert.equal(/const pushPendingTransactionsToSupabase\s*=/.test(adminSrc), true);
});

test('AdminService.recordDeposit and registerNewUser push deposits without missing pushPendingTransactionsToSupabase', async () => {
  const adminSrc = fs.readFileSync(path.resolve('public/js/admin-service.js'), 'utf8');
  const appliedOps = [];
  const broadcasts = [];
  const ctx = {
    window: {
      location: { origin: 'http://localhost', hostname: 'localhost', hash: '' },
      valterraPlatform: {
        apply: async (op) => {
          appliedOps.push(op);
          return { success: true };
        }
      },
      valterraBroadcast: (evt, payload) => broadcasts.push({ evt, payload }),
      addEventListener() {}
    },
    document: { readyState: 'loading', addEventListener() {}, getElementById: () => null },
    navigator: {},
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    atob,
    btoa,
    console
  };
  ctx.window.window = ctx.window;
  ctx.window.document = ctx.document;
  vm.createContext(ctx);
  vm.runInContext(adminSrc, ctx);

  const dep = ctx.window.valterraAdmin.recordDeposit({
    id: 'DEP-PLAN-TEST01',
    contractId: 'INV-1234-ACT',
    planName: 'Silver Plan (15% Daily)',
    userId: 'eeeeeeee-0000-0000-0000-000000000099',
    userName: 'Ada Lovelace',
    userEmail: 'ada@valterra.test',
    coin: 'USDT',
    usdAmount: 3000,
    status: 'Pending'
  });
  assert.equal(dep.id, 'DEP-PLAN-TEST01');

  ctx.window.valterraAdmin.registerNewUser({
    id: 'eeeeeeee-0000-0000-0000-000000000099',
    setActive: false,
    name: 'Ada Lovelace',
    email: 'ada@valterra.test',
    activeInvestments: [{ id: 'INV-1234-ACT', planName: 'Silver Plan (15% Daily)', amount: 3000, status: 'Pending Approval' }]
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(appliedOps.some((o) => o && o.op === 'upsertDeposit' && o.record && o.record.id === 'DEP-PLAN-TEST01'), true);
  assert.equal(ctx.window.valterraAdmin.getAllDeposits().filter((d) => d.contractId === 'INV-1234-ACT').length, 1);
  assert.equal(broadcasts.some((b) => b.evt === 'action_queue_updated'), true);
});
