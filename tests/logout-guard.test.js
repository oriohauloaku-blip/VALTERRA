import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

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

function loadAuthRuntime({ sessionData, profileData }) {
  const backendClientCode = fs.readFileSync(path.resolve('public/js/backend-client.js'), 'utf8');
  const authDashCode = fs.readFileSync(path.resolve('public/js/auth-dashboard.js'), 'utf8');

  const sess = makeBackingStore({
    'sb-nhindofyuxoyojanqrib-auth-token': '{"access_token":"tok_123"}',
    valterra_session_active: 'true',
    valterra_active_user_id: 'usr-1',
    valterra_prev_view: 'dashboard'
  });
  const local = makeBackingStore({
    'sb-nhindofyuxoyojanqrib-auth-token': '{"access_token":"tok_123"}'
  });

  const navCalls = [];
  const docListeners = {};
  let activeUserId = 'usr-1';
  const authListeners = [];

  const sbMockClient = {
    auth: {
      getSession: async () => ({ data: { session: sessionData }, error: null }),
      refreshSession: async () => ({ data: { session: sessionData }, error: null }),
      signOut: async () => {
        authListeners.forEach((cb) => cb('SIGNED_OUT', null));
        return { error: null };
      },
      onAuthStateChange: (cb) => {
        authListeners.push(cb);
        return { data: { subscription: { unsubscribe: () => {} } } };
      }
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: profileData, error: null }),
          neq: async () => ({ data: [], error: null })
        })
      })
    })
  };

  const windowObj = {
    location: { hash: '#dashboard', search: '', pathname: '/' },
    sessionStorage: sess.proxy,
    localStorage: local.proxy,
    appNavHistory: ['home', 'dashboard'],
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    dispatchEvent: () => {},
    addEventListener: () => {},
    showToast: () => {},
    updateHeaderAuthUI: () => {},
    navigateTo: (page, updateHist) => {
      navCalls.push({ page, updateHist });
    },
    history: {
      replaceState: (_s, _t, hash) => {
        windowObj.location.hash = hash;
      }
    },
    valterraAdmin: {
      setActiveUserId: (id) => { activeUserId = id; },
      getActiveUser: () => (activeUserId ? {
        id: 'usr-1',
        name: 'Verified Investor',
        email: 'investor@valterra.test',
        is_verified: true,
        verification_status: 'verified',
        portfolioVal: 5000,
        liquidUSD: 5000,
        activeInvestments: [],
        transactions: []
      } : null),
      getUserById: () => null,
      getAllUsers: () => [],
      getStoredUserInvestments: () => [],
      saveUsers: () => {},
      registerNewUser: (u) => u,
      isUserDeleted: () => false
    },
    crypto: { getRandomValues: (a) => a.fill(1) },
    supabase: {
      createClient: () => sbMockClient
    }
  };
  windowObj.window = windowObj;

  const docObj = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (evt, fn) => {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(fn);
    }
  };

  const context = {
    window: windowObj,
    document: docObj,
    sessionStorage: sess.proxy,
    localStorage: local.proxy,
    history: windowObj.history,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    fetch: async () => new Response('{}', { status: 200 }),
    Response,
    CustomEvent: windowObj.CustomEvent,
    URLSearchParams,
    btoa: (str) => Buffer.from(String(str), 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {}
  };

  vm.runInNewContext(backendClientCode, context, { filename: 'js/backend-client.js' });
  vm.runInNewContext(authDashCode, context, { filename: 'js/auth-dashboard.js' });

  return { windowObj, sess, local, navCalls, docListeners, getActiveUserId: () => activeUserId };
}

test('handleInstLogout clears tokens immediately, locks dashboard, and blocks reload/focus auto-login', async () => {
  const userObj = { id: 'usr-1', email: 'investor@valterra.test', user_metadata: { email_link_verified: true } };
  const profileObj = { id: 'usr-1', email: 'investor@valterra.test', full_name: 'Verified Investor', is_verified: true, verification_status: 'verified', balance: 5000 };
  const env = loadAuthRuntime({
    sessionData: { access_token: 'tok_123', expires_at: Math.floor(Date.now() / 1000) + 3600, user: userObj },
    profileData: profileObj
  });

  // Start signed in
  env.windowObj.investorState.user.id = 'usr-1';
  env.windowObj.investorState.user.email = 'investor@valterra.test';
  env.windowObj.investorState.user.isLoggedIn = true;
  assert.equal(env.windowObj.isInvestorLoggedIn(), true);

  // User clicks Log Out
  env.windowObj.handleInstLogout();

  // Synchronous clearance of auth keys and state (before async network logout completes)
  assert.equal(env.sess.data.has('valterra_session_token'), false, 'the session token is cleared synchronously');
  assert.equal(env.sess.data.get('valterra_logged_out'), 'true');
  assert.equal(env.sess.data.get('valterra_session_active'), undefined);
  assert.equal(env.sess.data.get('valterra_prev_view'), undefined);
  assert.equal(env.getActiveUserId(), null);
  assert.equal(env.windowObj.investorState.user.isLoggedIn, false);
  assert.equal(env.windowObj.investorState.user.id, '');
  assert.equal(env.windowObj.isInvestorLoggedIn(), false);
  assert.equal(env.navCalls[env.navCalls.length - 1].page, 'signin');

  // Window focus / background refresh after logout must NEVER log user back in
  const refreshed = await env.windowObj.refreshInvestorFromServer({ force: true });
  assert.equal(refreshed, false);
  assert.equal(env.windowObj.isInvestorLoggedIn(), false);

  // Simulated DOMContentLoaded on reload after logout must NEVER restore session
  for (const listener of env.docListeners.DOMContentLoaded || []) {
    await listener();
  }
  assert.equal(env.windowObj.isInvestorLoggedIn(), false);
  assert.equal(env.sess.data.get('valterra_session_active'), undefined);
  assert.equal(env.sess.data.get('valterra_logged_out'), 'true');
});
