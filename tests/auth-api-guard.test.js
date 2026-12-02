import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadSupabaseClient({ getSessionImpl, refreshSessionImpl, profileQuerySpy, fetchImpl }) {
  const code = fs.readFileSync(path.resolve('public/js/supabase-client.js'), 'utf8');
  const windowObj = {
    location: { hash: '', search: '', pathname: '/' },
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    dispatchEvent: () => {},
    crypto: {
      getRandomValues: (arr) => arr.fill(1)
    },
    supabase: {
      createClient: () => ({
        auth: {
          getSession: getSessionImpl,
          refreshSession: refreshSessionImpl,
          signInWithPassword: async () => ({ data: {}, error: new Error('not stubbed') }),
          signOut: async () => ({ error: null })
        },
        from: (table) => ({
          select: () => ({
            eq: () => ({
              single: async () => {
                if (profileQuerySpy) profileQuerySpy(table);
                return { data: { id: 'u1', is_admin: true }, error: null };
              }
            })
          })
        })
      })
    }
  };
  windowObj.window = windowObj;

  const context = {
    window: windowObj,
    console: { log: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    fetch: fetchImpl,
    Response,
    CustomEvent: windowObj.CustomEvent
  };

  vm.runInNewContext(code, context, { filename: 'js/supabase-client.js' });
  return windowObj;
}

test('valterraApi blocks unauthenticated protected requests locally while allowing public sign-up', async () => {
  const networkCalls = [];
  const win = loadSupabaseClient({
    getSessionImpl: async () => ({ data: { session: null }, error: null }),
    refreshSessionImpl: async () => ({ data: { session: null }, error: null }),
    fetchImpl: async (url, opts) => {
      networkCalls.push({ url, opts });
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

  assert.equal(networkCalls.length, 0, 'Unauthenticated protected calls must not hit the network');

  const signupRes = await win.valterraApi('/api/admin-users', {
    method: 'POST',
    body: { action: 'create', email: 'new@valterra.test', password: 'Password123!' }
  });
  assert.equal(signupRes.status, 201);
  assert.equal(networkCalls.length, 1, 'Public sign-up fallback must still reach /api/admin-users');
});

test('valterraApi refreshes expired session before requesting and retries once on 401', async () => {
  let refreshCount = 0;
  let currentToken = 'stale_tok';
  const authHeadersSeen = [];

  const win = loadSupabaseClient({
    getSessionImpl: async () => ({
      data: {
        session: {
          access_token: currentToken,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 'u1' }
        }
      },
      error: null
    }),
    refreshSessionImpl: async () => {
      refreshCount += 1;
      currentToken = 'fresh_tok';
      return {
        data: {
          session: {
            access_token: currentToken,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: 'u1' }
          }
        },
        error: null
      };
    },
    fetchImpl: async (url, opts) => {
      authHeadersSeen.push(opts.headers.Authorization);
      if (opts.headers.Authorization === 'Bearer stale_tok') {
        return new Response(JSON.stringify({ success: false }), { status: 401 });
      }
      return new Response(JSON.stringify({ success: true, users: [] }), { status: 200 });
    }
  });

  const res = await win.valterraApi('/api/admin-users', { method: 'GET' });
  assert.equal(res.status, 200);
  assert.equal(refreshCount, 1);
  assert.deepEqual(authHeadersSeen, ['Bearer stale_tok', 'Bearer fresh_tok']);
});

test('sbGetCurrentUser refuses expired unrefreshable session without hitting profiles table', async () => {
  let profileQueries = 0;
  const win = loadSupabaseClient({
    getSessionImpl: async () => ({
      data: {
        session: {
          access_token: 'expired_tok',
          expires_at: Math.floor(Date.now() / 1000) - 60,
          user: { id: 'u1' }
        }
      },
      error: null
    }),
    refreshSessionImpl: async () => ({
      data: { session: null },
      error: new Error('refresh failed')
    }),
    profileQuerySpy: () => {
      profileQueries += 1;
    },
    fetchImpl: async () => new Response('{}', { status: 200 })
  });

  const user = await win.sbGetCurrentUser();
  assert.equal(user, null);
  assert.equal(profileQueries, 0, 'Expired unrefreshable session must not query profiles REST API');
});
