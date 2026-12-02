import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { handleVerifyEmail } from '../server/verify-email.js';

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

test('init_pending preserves Supabase email_confirm until confirm runs, then persists verified status', async () => {
  const userId = 'eeeeeeee-0000-0000-0000-000000000005';
  const putPayloads = [];
  const db = {
    profiles: [
      {
        id: userId,
        email: 'fresh@valterra.test',
        is_admin: false,
        status: 'pending',
        is_verified: false,
        verification_status: 'pending',
        created_at: new Date().toISOString()
      }
    ],
    authUsers: {
      [userId]: { id: userId, email: 'fresh@valterra.test', user_metadata: {} }
    },
    platformRow: {
      address: JSON.stringify({ userVerifications: {} }),
      updated_at: '2026-11-28T00:00:00.000Z'
    }
  };

  const fakeFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);
    if (u.includes('/rest/v1/profiles') && method === 'GET') {
      return new Response(JSON.stringify(db.profiles), { status: 200 });
    }
    if (u.includes('/rest/v1/profiles') && method === 'PATCH') {
      Object.assign(db.profiles[0], JSON.parse(init.body));
      return new Response(JSON.stringify([db.profiles[0]]), { status: 200 });
    }
    if (u.includes('/auth/v1/admin/users/') && method === 'GET') {
      return new Response(JSON.stringify(db.authUsers[userId]), { status: 200 });
    }
    if (u.includes('/auth/v1/admin/users/') && method === 'PUT') {
      const parsed = JSON.parse(init.body);
      putPayloads.push(parsed);
      db.authUsers[userId].user_metadata = Object.assign({}, db.authUsers[userId].user_metadata, parsed.user_metadata);
      return new Response(JSON.stringify(db.authUsers[userId]), { status: 200 });
    }
    if (u.includes('/rest/v1/system_wallets') && method === 'GET') {
      return new Response(JSON.stringify([db.platformRow]), { status: 200 });
    }
    if (u.includes('/rest/v1/system_wallets') && method === 'PATCH') {
      const body = JSON.parse(init.body);
      db.platformRow = { address: body.address, updated_at: body.updated_at };
      return new Response(JSON.stringify([db.platformRow]), { status: 200 });
    }
    throw new Error(`Unexpected fetch ${method} ${u}`);
  };

  const env = { VITE_SUPABASE_URL: 'http://fake.supabase', SUPABASE_SERVICE_ROLE_KEY: 'srv_secret' };

  const pendingRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'init_pending', id: userId, email: 'fresh@valterra.test' },
    env,
    fetchImpl: fakeFetch
  });
  assert.equal(pendingRes.status, 200);
  assert.equal(putPayloads[0].email_confirm, undefined, 'init_pending must not set email_confirm:true prematurely');
  assert.equal(db.profiles[0].is_verified, false);
  assert.equal(db.profiles[0].verification_status, 'pending');

  const confirmRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', id: userId, email: 'fresh@valterra.test' },
    env,
    fetchImpl: fakeFetch
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(putPayloads[1].email_confirm, true, 'confirm sets email_confirm:true');
  assert.equal(putPayloads[1].user_metadata.email_confirm_bypassed, false);
  assert.equal(putPayloads[1].user_metadata.manual_verification_override, null);
  assert.equal(db.profiles[0].is_verified, true);
  assert.equal(db.profiles[0].verification_status, 'verified');
  assert.equal(db.profiles[0].status, 'active');
  assert.equal(db.authUsers[userId].user_metadata.email_link_verified, true);
  assert.equal(JSON.parse(db.platformRow.address).userVerifications[userId], true);

  // If an account was already confirmed at signup (e.g. Confirm Email OFF or admin fallback), init_pending flags email_confirm_bypassed
  db.authUsers[userId].email_confirmed_at = new Date().toISOString();
  db.authUsers[userId].user_metadata = {};
  const bypassedPending = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'init_pending', id: userId, email: 'fresh@valterra.test' },
    env,
    fetchImpl: fakeFetch
  });
  assert.equal(bypassedPending.status, 200);
  assert.equal(bypassedPending.body.verified, false);
  assert.equal(db.authUsers[userId].user_metadata.email_confirm_bypassed, true);

  // Confirm also promotes legacy 'pending review' profile status to 'active'
  db.profiles[0].is_verified = false;
  db.profiles[0].verification_status = 'pending';
  db.profiles[0].status = 'pending review';
  const reviewConfirm = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', id: userId, email: 'fresh@valterra.test' },
    env,
    fetchImpl: fakeFetch
  });
  assert.equal(reviewConfirm.status, 200);
  assert.equal(db.profiles[0].is_verified, true);
  assert.equal(db.profiles[0].status, 'active');
});

function buildEnv({ hash = '', search = '', dbState }) {
  const sbClientCode = fs.readFileSync(path.resolve('public/js/supabase-client.js'), 'utf8');
  const authDashCode = fs.readFileSync(path.resolve('public/js/auth-dashboard.js'), 'utf8');
  const sess = makeBackingStore({});
  const local = makeBackingStore({});
  let activeUserId = null;
  let adminUsers = [];
  const topVerEl = { innerHTML: '', style: { color: '' } };

  const navCalls = [];
  const toastCalls = [];
  const docListeners = {};
  const winListeners = {};
  const recordedDeposits = [];
  const adminTxCalls = [];

  const sbMockClient = {
    auth: {
      getSession: async () => ({ data: { session: dbState.currentSession }, error: null }),
      exchangeCodeForSession: async (code) => {
        if (code === 'valid_pkce_code') {
          dbState.currentSession = {
            access_token: 'cb_tok',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: dbState.authUser
          };
          return { data: { session: dbState.currentSession, user: dbState.authUser }, error: null };
        }
        return { data: { session: null, user: null }, error: new Error('invalid code') };
      },
      verifyOtp: async ({ token_hash, type }) => {
        if (token_hash === 'valid_otp_hash' && type) {
          dbState.authUser.email_confirmed_at = new Date().toISOString();
          dbState.currentSession = {
            access_token: 'otp_tok',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: dbState.authUser
          };
          return { data: { session: dbState.currentSession, user: dbState.authUser }, error: null };
        }
        return { data: { session: null, user: null }, error: new Error('invalid otp') };
      },
      getUser: async (tok) => ({
        data: { user: tok === 'cb_tok' ? dbState.authUser : null },
        error: null
      }),
      refreshSession: async () => ({ data: { session: dbState.currentSession }, error: null }),
      signInWithPassword: async () => {
        dbState.currentSession = {
          access_token: 'login_tok',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: Object.assign({}, dbState.authUser)
        };
        return { data: { user: dbState.currentSession.user, session: dbState.currentSession }, error: null };
      },
      signOut: async () => {
        dbState.currentSession = null;
        return { error: null };
      },
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } })
    },
    from: (table) => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: table === 'profiles' ? Object.assign({}, dbState.profile) : null,
            error: null
          }),
          neq: async () => ({ data: [], error: null })
        })
      })
    })
  };

  const windowObj = {
    location: { hash, search, pathname: '/' },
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
    addEventListener: (evt, fn) => {
      winListeners[evt] = winListeners[evt] || [];
      winListeners[evt].push(fn);
    },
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
    crypto: { getRandomValues: (a) => a.fill(1) },
    supabase: {
      createClient: () => {
        if (dbState.simulateGoTrueClearUrl) {
          windowObj.location.hash = '';
          windowObj.location.search = '';
        }
        return sbMockClient;
      }
    }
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
    if (u.includes('/api/verify-email') && init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.action === 'confirm' && (body.id === dbState.profile.id || body.email === dbState.profile.email)) {
        dbState.profile.is_verified = true;
        dbState.profile.verification_status = 'verified';
        dbState.profile.status = 'active';
        dbState.authUser.user_metadata.is_verified = true;
        dbState.authUser.user_metadata.verification_status = 'verified';
        dbState.authUser.user_metadata.email_link_verified = true;
        dbState.platformVerified = true;
        return new Response(JSON.stringify({ success: true, verified: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: false }), { status: 400 });
    }
    if (u.includes('/api/platform-state') && (init.method || 'GET') === 'GET') {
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

  vm.runInNewContext(sbClientCode, context, { filename: 'js/supabase-client.js' });
  vm.runInNewContext(authDashCode, context, { filename: 'js/auth-dashboard.js' });

  return { windowObj, topVerEl, navCalls, toastCalls, docListeners, recordedDeposits, adminTxCalls };
}

test('newly registered user verifies via Supabase callback without ?email= and shows Verified after login and re-login', async () => {
  const userId = 'ffffffff-0000-0000-0000-000000000006';
  const userEmail = 'newuser@valterra.test';
  const dbState = {
    authUser: {
      id: userId,
      email: userEmail,
      user_metadata: { is_verified: false, verification_status: 'pending', email_link_verified: false }
    },
    profile: {
      id: userId,
      email: userEmail,
      full_name: 'New User',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false,
    currentSession: null
  };

  // 1. Genuinely unverified user signing in still shows Verification Pending
  const unverifiedTab = buildEnv({ dbState });
  await unverifiedTab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: userEmail } : { value: 'SecretPass1!' })
  });
  assert.equal(unverifiedTab.windowObj.investorState.user.is_verified, false);
  assert.match(unverifiedTab.topVerEl.innerHTML, /Verification Pending/);

  // 2. User clicks Supabase verification link (?code=valid_pkce_code) in a new tab (empty sessionStorage, no ?email=)
  const confirmTab = buildEnv({ search: '?code=valid_pkce_code', dbState });
  await confirmTab.windowObj.confirmUserEmailFromLink('');
  assert.equal(confirmTab.windowObj.isInvestorLoggedIn(), false, 'Confirmation never auto-logs in user');
  assert.equal(dbState.profile.is_verified, true);
  assert.equal(dbState.profile.verification_status, 'verified');
  assert.equal(dbState.platformVerified, true);

  // 3. Verified user signs in -> shows Verified Member, NOT Verification Pending
  const loginTab = buildEnv({ dbState });
  await loginTab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: userEmail } : { value: 'SecretPass1!' })
  });
  assert.equal(loginTab.windowObj.investorState.user.is_verified, true);
  assert.equal(loginTab.windowObj.investorState.user.verification_status, 'verified');
  assert.match(loginTab.topVerEl.innerHTML, /Verified Member/);

  // 4. Logout and sign back in -> Verified Member persists
  loginTab.windowObj.handleInstLogout();
  assert.equal(loginTab.windowObj.isInvestorLoggedIn(), false);
  await loginTab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: userEmail } : { value: 'SecretPass1!' })
  });
  assert.equal(loginTab.windowObj.investorState.user.is_verified, true);
  assert.match(loginTab.topVerEl.innerHTML, /Verified Member/);
});

test('implicit #access_token&type=signup link in fresh tab resolves identity before sign-out', async () => {
  const userId = '11111111-0000-0000-0000-000000000011';
  const userEmail = 'implicit@valterra.test';
  const dbState = {
    authUser: {
      id: userId,
      email: userEmail,
      user_metadata: { is_verified: false, verification_status: 'pending', email_link_verified: false }
    },
    profile: {
      id: userId,
      email: userEmail,
      full_name: 'Implicit User',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false,
    currentSession: null
  };

  const confirmTab = buildEnv({ hash: '#access_token=cb_tok&expires_in=3600&type=signup', dbState });
  await confirmTab.windowObj.confirmUserEmailFromLink('');
  assert.equal(confirmTab.windowObj.isInvestorLoggedIn(), false);
  assert.equal(dbState.profile.is_verified, true);
  assert.equal(dbState.profile.verification_status, 'verified');
  assert.equal(dbState.platformVerified, true);

  const loginTab = buildEnv({ dbState });
  await loginTab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: userEmail } : { value: 'SecretPass1!' })
  });
  assert.equal(loginTab.windowObj.investorState.user.is_verified, true);
  assert.match(loginTab.topVerEl.innerHTML, /Verified Member/);
});

test('TEST 1 & 2: Supabase email_confirmed_at updates Verification Pending on login & captures URL callback even if GoTrue clears hash', async () => {
  const userId = '22222222-0000-0000-0000-000000000022';
  const userEmail = 'provider@valterra.test';

  // Case A: Auto-confirmed fallback account (email_confirm_bypassed: true) must STILL display Verification Pending
  const unverifiedBypassedState = {
    authUser: {
      id: userId,
      email: userEmail,
      email_confirmed_at: new Date().toISOString(),
      user_metadata: {
        is_verified: false,
        verification_status: 'pending',
        email_link_verified: false,
        email_confirm_bypassed: true
      }
    },
    profile: {
      id: userId,
      email: userEmail,
      full_name: 'Unverified Investor',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false,
    currentSession: null
  };

  const pendingTab = buildEnv({ dbState: unverifiedBypassedState });
  await pendingTab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: userEmail } : { value: 'SecretPass1!' })
  });
  assert.equal(pendingTab.windowObj.investorState.user.is_verified, false);
  assert.equal(pendingTab.windowObj.investorState.user.verification_status, 'pending');
  assert.match(pendingTab.topVerEl.innerHTML, /Verification Pending/);

  // Reload session should also keep Verification Pending visible (not revert)
  for (const listener of pendingTab.docListeners.DOMContentLoaded || []) {
    await listener();
  }
  assert.equal(pendingTab.windowObj.investorState.user.is_verified, false);
  assert.match(pendingTab.topVerEl.innerHTML, /Verification Pending/);

  // Case B: User clicked Supabase email link -> Supabase sets email_confirmed_at, even while profiles/PLATFORM_STATE were stale
  const confirmedState = {
    authUser: {
      id: userId,
      email: userEmail,
      email_confirmed_at: new Date().toISOString(),
      user_metadata: { is_verified: false, verification_status: 'pending', email_link_verified: false }
    },
    profile: {
      id: userId,
      email: userEmail,
      full_name: 'Verified Investor',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false,
    currentSession: null
  };

  const verifiedLoginTab = buildEnv({ dbState: confirmedState });
  await verifiedLoginTab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: userEmail } : { value: 'SecretPass1!' })
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(verifiedLoginTab.windowObj.investorState.user.is_verified, true);
  assert.equal(verifiedLoginTab.windowObj.investorState.user.verification_status, 'verified');
  assert.match(verifiedLoginTab.topVerEl.innerHTML, /Verified Member/);
  assert.equal(confirmedState.profile.is_verified, true, 'Self-heals stale profile record in Supabase');
  assert.equal(confirmedState.platformVerified, true, 'Self-heals stale PLATFORM_STATE verification');

  // Case C: GoTrueClient clears #access_token=...&type=signup immediately at createClient -> getInitialAuthCallback preserves it
  const wipedHashState = {
    simulateGoTrueClearUrl: true,
    authUser: {
      id: '33333333-0000-0000-0000-000000000033',
      email: 'hashwiped@valterra.test',
      email_confirmed_at: new Date().toISOString(),
      user_metadata: { is_verified: false, verification_status: 'pending', email_link_verified: false }
    },
    profile: {
      id: '33333333-0000-0000-0000-000000000033',
      email: 'hashwiped@valterra.test',
      full_name: 'Wiped Hash User',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false,
    currentSession: null
  };
  const cbTab = buildEnv({ hash: '#access_token=cb_tok&expires_in=3600&type=signup', dbState: wipedHashState });
  assert.equal(cbTab.windowObj.location.hash, '', 'Simulates GoTrueClient wiping hash on init');
  assert.equal(cbTab.windowObj.getInitialAuthCallback().isEmailConfirm, true);
  await cbTab.windowObj.confirmUserEmailFromLink('');
  assert.equal(wipedHashState.profile.is_verified, true);
  assert.equal(wipedHashState.platformVerified, true);

  // Case D: ?token_hash=valid_otp_hash&type=signup verifies via verifyOtp
  const otpState = {
    authUser: {
      id: '44444444-0000-0000-0000-000000000044',
      email: 'otphash@valterra.test',
      user_metadata: { is_verified: false, verification_status: 'pending', email_link_verified: false }
    },
    profile: {
      id: '44444444-0000-0000-0000-000000000044',
      email: 'otphash@valterra.test',
      full_name: 'OTP Hash User',
      status: 'pending',
      is_verified: false,
      verification_status: 'pending'
    },
    platformVerified: false,
    currentSession: null
  };
  const otpTab = buildEnv({ search: '?token_hash=valid_otp_hash&type=signup', dbState: otpState });
  await otpTab.windowObj.confirmUserEmailFromLink('');
  assert.equal(otpState.profile.is_verified, true);
  assert.equal(otpState.platformVerified, true);
});

test('TEST 3 & 4: Investment attempt never shows extra email verification screen while preserving auth, suspension, balance, and pending approval rules', async () => {
  const userId = '55555555-0000-0000-0000-000000000055';
  const dbState = {
    authUser: {
      id: userId,
      email: 'investor.invest@valterra.test',
      email_confirmed_at: new Date().toISOString(),
      user_metadata: { is_verified: true, verification_status: 'verified', email_link_verified: true }
    },
    profile: {
      id: userId,
      email: 'investor.invest@valterra.test',
      full_name: 'Active Investor',
      balance: 2500,
      liquid_usd: 2500,
      status: 'active',
      is_verified: true,
      verification_status: 'verified'
    },
    platformVerified: true,
    currentSession: null
  };

  const tab = buildEnv({ dbState });
  await tab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: 'investor.invest@valterra.test' } : { value: 'SecretPass1!' })
  });
  tab.navCalls.length = 0;
  tab.toastCalls.length = 0;

  // 1. Balance investment attempt succeeds -> goes to dashboard, NOT verify-email, stays Pending Approval
  const balResult = tab.windowObj.activateInvestmentPlan('Bronze Plan (10% Daily)', 1000, 'balance');
  assert.equal(balResult, true);
  assert.equal(tab.navCalls.includes('verify-email'), false, 'Investment must never redirect to verify-email');
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'dashboard');
  assert.equal(tab.toastCalls.some((t) => /email verification required/i.test(t.msg)), false);
  assert.equal(tab.windowObj.investorState.user.liquidUSD, 1500, 'Liquid balance escrowed accurately');
  assert.equal(tab.windowObj.investorState.user.activeInvestments[0].status, 'Pending Approval', 'Investments are never auto-approved');
  assert.equal(tab.recordedDeposits.length, 1);

  // 2. Crypto investment attempt also proceeds without email verification redirect even if state has pending flag
  tab.windowObj.investorState.user.is_verified = false;
  tab.windowObj.investorState.user.verification_status = 'pending';
  tab.navCalls.length = 0;
  const cryptoResult = tab.windowObj.activateInvestmentPlan('Silver Plan (15% Daily)', 2000, 'crypto', { coin: 'BTC', txHash: '0xabc' });
  assert.equal(cryptoResult, true);
  assert.equal(tab.navCalls.includes('verify-email'), false);
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'dashboard');

  // 3. Preserved security & validation rules:
  // Suspended account rejected
  tab.windowObj.investorState.user.status = 'Suspended';
  assert.equal(tab.windowObj.activateInvestmentPlan('Bronze Plan (10% Daily)', 500, 'balance'), false);
  assert.equal(tab.toastCalls.some((t) => /Suspended/i.test(t.msg)), true);
  tab.windowObj.investorState.user.status = 'Active';

  // Insufficient balance rejected
  assert.equal(tab.windowObj.activateInvestmentPlan('Diamond Plan (20% Daily)', 50000, 'balance'), false);

  // Unauthenticated user redirected to signin
  tab.windowObj.handleInstLogout();
  tab.navCalls.length = 0;
  assert.equal(tab.windowObj.activateInvestmentPlan('Bronze Plan (10% Daily)', 500, 'balance'), false);
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'signin');

  // TEST 5: Signing back in with verified account keeps verified status and no extra verification prompt
  await tab.windowObj.handleInstitutionalLogin({
    querySelector: (sel) => (sel.includes('email') ? { value: 'investor.invest@valterra.test' } : { value: 'SecretPass1!' })
  });
  assert.equal(tab.windowObj.investorState.user.is_verified, true);
  assert.match(tab.topVerEl.innerHTML, /Verified Member/);
});
