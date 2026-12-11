// Email verification state: server-side init_pending / confirm, and the
// dashboard's handling of the verification landing page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { handleVerifyEmail } from '../server/verify-email.js';
import { createFakeDb } from './helpers/fake-db.js';

function makeBackingStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  const proxy = new Proxy(data, {
    get(target, prop) {
      if (prop === 'getItem') return (k) => (target.has(k) ? target.get(k) : null);
      if (prop === 'setItem') return (k, v) => { target.set(k, String(v)); };
      if (prop === 'removeItem') return (k) => { target.delete(k); };
      if (prop === 'clear') return () => { target.clear(); };
      return target.get(prop);
    },
    ownKeys(target) {
      return Array.from(target.keys());
    },
    getOwnPropertyDescriptor(target, prop) {
      if (!target.has(prop)) return undefined;
      return { enumerable: true, configurable: true, value: target.get(prop) };
    }
  });
  return { data, proxy };
}

test('init_pending leaves the account pending, then confirm persists verified status', async () => {
  const userId = 'eeeeeeee-0000-0000-0000-000000000005';
  const world = createFakeDb({
    users: [{
      id: userId,
      email: 'fresh@valterra.test',
      is_admin: false,
      status: 'pending',
      is_verified: false,
      verification_status: 'pending',
      created_at: new Date().toISOString()
    }],
    platform_state: { userVerifications: {} }
  });

  const pendingRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'init_pending', id: userId, email: 'fresh@valterra.test' },
    env: {},
    db: world.db
  });
  assert.equal(pendingRes.status, 200);
  assert.equal(pendingRes.body.verified, false);

  let stored = world.tables.users.find((u) => u.id === userId);
  assert.equal(stored.is_verified, false, 'init_pending must not verify the account');
  assert.equal(stored.verification_status, 'pending');

  const confirmRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', id: userId, email: 'fresh@valterra.test' },
    env: {},
    db: world.db
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.body.verified, true);

  stored = world.tables.users.find((u) => u.id === userId);
  assert.equal(stored.is_verified, true);
  assert.equal(stored.verification_status, 'verified');
  assert.equal(stored.status, 'active');
  assert.equal(world.platformState.userVerifications[userId], true);
});

test('viewFor: a verified users row wins over a stale blob false, blob-only verification still surfaces', async () => {
  const { viewFor } = await import('../server/state.js');
  const caller = { id: 'eeeeeeee-0000-0000-0000-000000000010', email: 'blob@valterra.test', isAdmin: false };
  const stale = { userVerifications: { [caller.id]: false, [caller.email]: false } };

  // DB verified + stale blob false -> true (the bounce bug)
  assert.equal(viewFor(stale, caller, true).verified, true);
  // DB unverified + blob false -> false
  assert.equal(viewFor(stale, caller, false).verified, false);
  // DB unverified + blob true (admin setVerification only) -> true, unchanged
  const blobTrue = { userVerifications: { [caller.id]: true } };
  assert.equal(viewFor(blobTrue, caller, false).verified, true);
  // No authoritative flag (existing callers/tests) -> blob verdict unchanged
  assert.equal(viewFor(stale, caller).verified, false);
  assert.equal(viewFor(blobTrue, caller).verified, true);
  assert.equal(viewFor({}, caller).verified, null);
});

test('confirm promotes a legacy "pending review" account to active', async () => {
  const userId = 'eeeeeeee-0000-0000-0000-000000000006';
  const world = createFakeDb({
    users: [{
      id: userId,
      email: 'legacy@valterra.test',
      is_admin: false,
      status: 'pending review',
      is_verified: false,
      verification_status: 'pending',
      created_at: new Date().toISOString()
    }]
  });

  const res = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', id: userId, email: 'legacy@valterra.test' },
    env: {},
    db: world.db
  });

  assert.equal(res.status, 200);
  const stored = world.tables.users.find((u) => u.id === userId);
  assert.equal(stored.is_verified, true);
  assert.equal(stored.status, 'active');
});

test('init_pending is refused for an account that is not a fresh registration', async () => {
  const userId = 'eeeeeeee-0000-0000-0000-000000000007';
  const world = createFakeDb({
    users: [{
      id: userId,
      email: 'old@valterra.test',
      is_admin: false,
      status: 'pending',
      is_verified: false,
      verification_status: 'pending',
      created_at: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString()
    }]
  });

  const res = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'init_pending', id: userId, email: 'old@valterra.test' },
    env: {},
    db: world.db
  });

  assert.equal(res.status, 403);
});

test('an administrator account cannot be verified through the email endpoint', async () => {
  const userId = 'eeeeeeee-0000-0000-0000-000000000008';
  const world = createFakeDb({
    users: [{
      id: userId,
      email: 'admin@valterra.test',
      is_admin: true,
      status: 'active',
      is_verified: true,
      verification_status: 'verified',
      created_at: new Date().toISOString()
    }]
  });

  const res = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', id: userId, email: 'admin@valterra.test' },
    env: {},
    db: world.db
  });

  assert.equal(res.status, 403);
});

// ---------------------------------------------------------------------------
// Dashboard: the verification landing page (?verified=1&email=...) must show
// the confirmed state and must never create a session.
// ---------------------------------------------------------------------------

function buildEnv({ search = '', dbState }) {
  const backendClientCode = fs.readFileSync(path.resolve('public/js/backend-client.js'), 'utf8');
  const authDashCode = fs.readFileSync(path.resolve('public/js/auth-dashboard.js'), 'utf8');
  const sess = makeBackingStore({});
  const local = makeBackingStore({});
  let activeUserId = null;
  const adminUsers = [];
  const topVerEl = { innerHTML: '', style: { color: '' } };

  const navCalls = [];
  const toastCalls = [];
  const docListeners = {};
  const winListeners = [];
  const recordedDeposits = [];
  const adminTxCalls = [];
  const fetchCalls = [];

  const windowObj = {
    location: { hash: '', search, pathname: '/' },
    sessionStorage: sess.proxy,
    localStorage: local.proxy,
    appNavHistory: ['home'],
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    dispatchEvent: () => {},
    addEventListener: (evt, fn) => { winListeners.push({ evt, fn }); },
    scrollTo: () => {},
    showToast: (msg, kind) => { toastCalls.push({ msg, kind }); },
    closeAllModals: () => {},
    updateHeaderAuthUI: () => {},
    renderActiveInvestmentsTable: () => {},
    navigateTo: (page) => {
      windowObj._lastNav = page;
      navCalls.push(page);
    },
    history: {
      replaceState: (_s, _t, url) => { windowObj._lastReplacedUrl = url; }
    },
    executeRecaptchaV3: async () => null,
    valterraAdmin: {
      setActiveUserId: (id) => { activeUserId = id; },
      getActiveUser: () => adminUsers.find((u) => u.id === activeUserId) || null,
      getUserById: (id) => adminUsers.find((u) => u.id === id) || null,
      getAllUsers: () => adminUsers,
      getStoredUserInvestments: () => [],
      recordDeposit: (rec) => { recordedDeposits.push(rec); },
      addUserTransaction: (id, tx) => { adminTxCalls.push({ id, tx }); },
      updateUser: (id, upd) => {
        const u = adminUsers.find((x) => x.id === id);
        if (u) Object.assign(u, upd);
      },
      setStoredUserInvestments: () => {},
      saveUsers: () => {},
      registerNewUser: (u) => {
        const idx = adminUsers.findIndex((x) => x.id === u.id || x.email === u.email);
        if (idx === -1) adminUsers.push(u);
        else Object.assign(adminUsers[idx], u);
        activeUserId = u.id;
        return adminUsers.find((x) => x.id === u.id);
      },
      isUserDeleted: () => false
    },
    crypto: { getRandomValues: (a) => a.fill(1) }
  };
  windowObj.window = windowObj;

  const docObj = {
    visibilityState: 'visible',
    getElementById: (id) => (id === 'topUserVerificationStatus' ? topVerEl : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (evt, fn) => {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(fn);
    }
  };

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: (init.method || 'GET').toUpperCase() });
    if (u.includes('/api/verify-email') && init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.action === 'confirm' && (body.id === dbState.profile.id || body.email === dbState.profile.email)) {
        dbState.profile.is_verified = true;
        dbState.profile.verification_status = 'verified';
        dbState.profile.status = 'active';
        dbState.platformVerified = true;
        return new Response(JSON.stringify({ success: true, verified: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: false }), { status: 400 });
    }
    if (u.includes('/api/auth/login') && init.method === 'POST') {
      return new Response(JSON.stringify({
        success: true,
        token: 'login_tok',
        user: { ...dbState.profile },
        profile: { ...dbState.profile }
      }), { status: 200 });
    }
    if (u.includes('/api/auth/me')) {
      return new Response(JSON.stringify({ success: true, user: { ...dbState.profile }, profile: { ...dbState.profile } }), { status: 200 });
    }
    if (u.includes('/api/platform-state')) {
      return new Response(JSON.stringify({
        success: true,
        role: 'investor',
        verified: dbState.platformVerified,
        investments: [],
        transactions: [],
        deposits: [],
        withdrawals: []
      }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };

  const context = {
    window: windowObj,
    document: docObj,
    sessionStorage: sess.proxy,
    localStorage: local.proxy,
    history: windowObj.history,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    fetch: fetchImpl,
    Response,
    CustomEvent: windowObj.CustomEvent,
    URLSearchParams,
    btoa: (str) => Buffer.from(String(str), 'binary').toString('base64'),
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {}
  };

  vm.runInNewContext(backendClientCode, context, { filename: 'js/backend-client.js' });
  vm.runInNewContext(authDashCode, context, { filename: 'js/auth-dashboard.js' });

  return { windowObj, topVerEl, navCalls, toastCalls, docListeners, recordedDeposits, adminTxCalls, fetchCalls };
}

const loginForm = (email) => ({
  querySelector: (sel) => (sel.includes('email') ? { value: email } : { value: 'SecretPass1!' })
});

test('a DB-verified investor is not bounced when the platform blob still says unverified', async () => {
  // Regression: token confirmation wrote users.is_verified=true but the blob
  // kept init_pending's `false`; the login resolver let that false veto the
  // profile and redirected verified users back to the verify screen.
  const dbState = {
    profile: {
      id: 'ffffffff-0000-0000-0000-000000000009',
      email: 'healed@valterra.test',
      full_name: 'Healed User',
      status: 'active',
      is_verified: true,
      verification_status: 'verified'
    },
    platformVerified: false
  };

  const tab = buildEnv({ dbState });
  await tab.windowObj.handleInstitutionalLogin(loginForm('healed@valterra.test'));

  assert.equal(tab.windowObj.investorState.user.is_verified, true);
  assert.equal(tab.windowObj.investorState.user.verification_status, 'verified');
  assert.equal(tab.windowObj.isInvestorLoggedIn(), true, 'verified login must establish a session');
  assert.equal(tab.navCalls.includes('verify-email'), false, 'must not bounce to the verification page');
  assert.match(tab.topVerEl.innerHTML, /Verified Member/);
});

test('an unverified investor signing in still shows Verification Pending', async () => {
  const dbState = {
    profile: {
      id: 'ffffffff-0000-0000-0000-000000000006',
      email: 'newuser@valterra.test',
      full_name: 'New User',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false
  };

  const tab = buildEnv({ dbState });
  await tab.windowObj.handleInstitutionalLogin(loginForm('newuser@valterra.test'));

  assert.equal(tab.windowObj.investorState.user.is_verified, false);
  assert.match(tab.topVerEl.innerHTML, /Verification Pending/);
});

test('the verification landing page confirms the email and never creates a session', async () => {
  const dbState = {
    profile: {
      id: 'ffffffff-0000-0000-0000-000000000007',
      email: 'landing@valterra.test',
      full_name: 'Landing User',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false
  };

  const tab = buildEnv({ search: '?verified=1&email=landing%40valterra.test', dbState });
  await tab.windowObj.confirmUserEmailFromLink('');

  assert.equal(tab.windowObj.isInvestorLoggedIn(), false, 'confirmation never auto-logs the user in');
  assert.equal(dbState.profile.is_verified, true);
  assert.equal(dbState.profile.verification_status, 'verified');
  assert.equal(dbState.platformVerified, true);
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'signin', 'the user is sent to sign in');
});

test('a verified investor signing in shows Verified Member, and it survives a re-login', async () => {
  const dbState = {
    profile: {
      id: 'ffffffff-0000-0000-0000-000000000008',
      email: 'verified@valterra.test',
      full_name: 'Verified User',
      status: 'active',
      is_verified: true,
      verification_status: 'verified'
    },
    platformVerified: true
  };

  const tab = buildEnv({ dbState });
  await tab.windowObj.handleInstitutionalLogin(loginForm('verified@valterra.test'));

  assert.equal(tab.windowObj.investorState.user.is_verified, true);
  assert.equal(tab.windowObj.investorState.user.verification_status, 'verified');
  assert.match(tab.topVerEl.innerHTML, /Verified Member/);

  tab.windowObj.handleInstLogout();
  assert.equal(tab.windowObj.isInvestorLoggedIn(), false);

  await tab.windowObj.handleInstitutionalLogin(loginForm('verified@valterra.test'));
  assert.equal(tab.windowObj.investorState.user.is_verified, true);
  assert.match(tab.topVerEl.innerHTML, /Verified Member/);
});

test('an investment attempt never redirects to the verification screen and keeps the approval rules', async () => {
  const dbState = {
    profile: {
      id: '55555555-0000-0000-0000-000000000055',
      email: 'investor.invest@valterra.test',
      full_name: 'Active Investor',
      balance: 2500,
      liquid_usd: 2500,
      status: 'active',
      is_verified: true,
      verification_status: 'verified'
    },
    platformVerified: true
  };

  const tab = buildEnv({ dbState });
  await tab.windowObj.handleInstitutionalLogin(loginForm('investor.invest@valterra.test'));
  tab.navCalls.length = 0;
  tab.toastCalls.length = 0;

  // 1. Balance investment succeeds -> dashboard, never verify-email, stays Pending Approval
  const balResult = tab.windowObj.activateInvestmentPlan('Bronze Plan (10% Daily)', 1000, 'balance');
  assert.equal(balResult, true);
  assert.equal(tab.navCalls.includes('verify-email'), false, 'Investment must never redirect to verify-email');
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'dashboard');
  assert.equal(tab.toastCalls.some((t) => /email verification required/i.test(t.msg)), false);
  assert.equal(tab.windowObj.investorState.user.liquidUSD, 1500, 'Liquid balance escrowed accurately');
  assert.equal(tab.windowObj.investorState.user.activeInvestments[0].status, 'Pending Approval', 'Investments are never auto-approved');
  assert.equal(tab.recordedDeposits.length, 1);

  // 2. Crypto investment also proceeds without a verification redirect
  tab.windowObj.investorState.user.is_verified = false;
  tab.windowObj.investorState.user.verification_status = 'pending';
  tab.navCalls.length = 0;
  const cryptoResult = tab.windowObj.activateInvestmentPlan('Silver Plan (15% Daily)', 2000, 'crypto', { coin: 'BTC', txHash: '0xabc' });
  assert.equal(cryptoResult, true);
  assert.equal(tab.navCalls.includes('verify-email'), false);
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'dashboard');

  // 3. Preserved security & validation rules
  tab.windowObj.investorState.user.status = 'Suspended';
  assert.equal(tab.windowObj.activateInvestmentPlan('Bronze Plan (10% Daily)', 500, 'balance'), false);
  assert.equal(tab.toastCalls.some((t) => /Suspended/i.test(t.msg)), true);
  tab.windowObj.investorState.user.status = 'Active';

  assert.equal(tab.windowObj.activateInvestmentPlan('Diamond Plan (20% Daily)', 50000, 'balance'), false, 'insufficient balance is refused');

  tab.windowObj.handleInstLogout();
  tab.navCalls.length = 0;
  assert.equal(tab.windowObj.activateInvestmentPlan('Bronze Plan (10% Daily)', 500, 'balance'), false);
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'signin', 'an unauthenticated visitor is sent to sign in');

  // 4. Signing back in with a verified account keeps the verified status
  await tab.windowObj.handleInstitutionalLogin(loginForm('investor.invest@valterra.test'));
  assert.equal(tab.windowObj.investorState.user.is_verified, true);
  assert.match(tab.topVerEl.innerHTML, /Verified Member/);
});
