// The browser API wrapper must refuse protected calls without a session, and
// must retry once with a fresh token when the server answers 401.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadBackendClient({ token = null, fetchImpl, meImpl } = {}) {
  const code = fs.readFileSync(path.resolve('public/js/backend-client.js'), 'utf8');
  const store = new Map();
  if (token) store.set('valterra_session_token', token);

  const windowObj = {
    location: { hash: '', search: '', pathname: '/' },
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    dispatchEvent: () => {},
    addEventListener: () => {},
    crypto: { getRandomValues: (arr) => arr.fill(1) }
  };
  windowObj.window = windowObj;

  const context = {
    window: windowObj,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    fetch: fetchImpl,
    Response,
    CustomEvent: windowObj.CustomEvent,
    URLSearchParams,
    Uint8Array,
    JSON,
    Date,
    Math,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    Error
  };

  vm.runInNewContext(code, context, { filename: 'js/backend-client.js' });
  return { win: windowObj, store };
}

test('valterraApi blocks unauthenticated protected requests locally while allowing public sign-up', async () => {
  const networkCalls = [];
  const { win } = loadBackendClient({
    token: null,
    fetchImpl: async (url, opts) => {
      networkCalls.push({ url, opts });
      // /api/auth/me is the cookie-session probe; it reports "no session".
      if (String(url).includes('/api/auth/me')) {
        return new Response(JSON.stringify({ success: false }), { status: 401 });
      }
      return new Response(JSON.stringify({ success: true }), { status: 201 });
    }
  });

  const psGet = await win.valterraApi('/api/platform-state', { method: 'GET' });
  assert.equal(psGet.status, 401);

  const auGet = await win.valterraApi('/api/admin-users', { method: 'GET' });
  assert.equal(auGet.status, 401);

  const auQueue = await win.valterraApi('/api/admin-users', {
    method: 'POST',
    body: { action: 'get_pending_queue' }
  });
  assert.equal(auQueue.status, 401);

  const pvGet = await win.valterraPlatform.get();
  assert.equal(pvGet, null);

  const protectedCalls = networkCalls.filter((c) => !String(c.url).includes('/api/auth/me'));
  assert.equal(protectedCalls.length, 0, 'Unauthenticated protected calls must not hit the network');

  const signupRes = await win.valterraApi('/api/admin-users', {
    method: 'POST',
    body: { action: 'create', email: 'new@valterra.test', password: 'Password123!' }
  });
  assert.equal(signupRes.status, 201);
  assert.equal(
    networkCalls.filter((c) => String(c.url).includes('/api/admin-users')).length,
    1,
    'Public sign-up must still reach /api/admin-users'
  );
});

test('valterraApi retries once with a rotated token after a 401', async () => {
  const authHeadersSeen = [];
  let calls = 0;
  let rotated = false;

  const { win } = loadBackendClient({
    token: 'stale_tok',
    fetchImpl: async (url, opts) => {
      calls += 1;
      const u = String(url);
      if (u.includes('/api/auth/me')) {
        // Another tab rotated the session; the server now knows the new token.
        rotated = true;
        return new Response(JSON.stringify({ success: true, user: { id: 'u1' }, profile: { id: 'u1' } }), { status: 200 });
      }
      authHeadersSeen.push(opts.headers.Authorization);
      if (opts.headers.Authorization === 'Bearer stale_tok') {
        return new Response(JSON.stringify({ success: false }), { status: 401 });
      }
      return new Response(JSON.stringify({ success: true, users: [] }), { status: 200 });
    }
  });

  // Simulate the rotation landing in storage while the first request is in flight.
  const originalFetch = win.valterraApi;
  const res = await (async () => {
    const pending = originalFetch('/api/admin-users', { method: 'GET' });
    win.sessionStorage.setItem('valterra_session_token', 'fresh_tok');
    return pending;
  })();

  assert.equal(rotated, true, 'the retry re-read the session');
  assert.equal(res.status, 200);
  assert.deepEqual(authHeadersSeen, ['Bearer stale_tok', 'Bearer fresh_tok']);
  assert.equal(calls, 3, 'one rejected call, one session probe, one retry');
});

test('a dead token is dropped so it is not replayed', async () => {
  const { win, store } = loadBackendClient({
    token: 'dead_tok',
    fetchImpl: async () => new Response(JSON.stringify({ success: false }), { status: 401 })
  });

  const res = await win.valterraApi('/api/admin-users', { method: 'GET' });
  assert.equal(res.status, 401);
  assert.equal(store.has('valterra_session_token'), false, 'the rejected token is cleared');
});

test('authGetCurrentUser returns null when the server has no session', async () => {
  const { win } = loadBackendClient({
    token: null,
    fetchImpl: async () => new Response(JSON.stringify({ success: false }), { status: 401 })
  });

  const user = await win.authGetCurrentUser();
  assert.equal(user, null);
});

test('authGetCurrentUser returns the profile when the server has a session', async () => {
  const profile = { id: 'u1', email: 'a@b.test', is_admin: false, is_verified: true };
  const { win } = loadBackendClient({
    token: 'tok',
    fetchImpl: async () => new Response(JSON.stringify({ success: true, user: profile, profile }), { status: 200 })
  });

  const current = await win.authGetCurrentUser();
  assert.equal(current.user.id, 'u1');
  assert.equal(current.user.email, 'a@b.test');
  assert.equal(current.profile.is_verified, true);
});

test('a cookie-only session is used without an Authorization header', async () => {
  const seen = [];
  const profile = { id: 'u2', email: 'cookie@b.test', is_admin: false };
  const { win } = loadBackendClient({
    token: null,
    fetchImpl: async (url, opts) => {
      seen.push({ url: String(url), auth: opts.headers.Authorization });
      if (String(url).includes('/api/auth/me')) {
        return new Response(JSON.stringify({ success: true, user: profile, profile }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, users: [] }), { status: 200 });
    }
  });

  const res = await win.valterraApi('/api/admin-users', { method: 'GET' });
  assert.equal(res.status, 200);
  const adminCall = seen.find((c) => c.url.includes('/api/admin-users'));
  assert.equal(adminCall.auth, undefined, 'the httpOnly cookie carries the session, not a header');
});
