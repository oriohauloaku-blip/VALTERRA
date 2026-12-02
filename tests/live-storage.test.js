// Unit tests for live Supabase storage guarantees and zero-localStorage isolation
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyOperation, viewFor, HttpError } from '../server/core.js';
import { handleVerifyEmail } from '../server/verify-email.js';

const alice = { id: 'aaaaaaaa-0000-0000-0000-000000000001', email: 'alice@example.com', isAdmin: false };
const admin = { id: 'cccccccc-0000-0000-0000-000000000003', email: 'admin@example.com', isAdmin: true };

test('zero localStorage reads or writes exist in application runtime files', () => {
  const files = [
    'app/layout.js',
    'components/ValterraPlatform.jsx',
    'components/ValterraBootstrap.jsx',
    'lib/valterra-shell.js',
    'public/js/admin-service.js',
    'public/js/auth-dashboard.js',
    'public/js/main.js',
    'public/js/referral-service.js',
    'public/js/supabase-client.js',
    'public/js/supabase.js',
    'public/js/live-sync.js',
    'public/js/smtp-service.js',
    'public/js/email-security.js'
  ];

  for (const relPath of files) {
    const absPath = path.resolve(relPath);
    const content = fs.readFileSync(absPath, 'utf8');
    // Only removeItem inside purgeLegacyLocalStorage() is permitted
    const getOrSetMatches = content.match(/localStorage\.(getItem|setItem|clear)\s*\(/g) || [];
    assert.equal(
      getOrSetMatches.length,
      0,
      `Expected zero localStorage getItem/setItem/clear calls in ${relPath}, found: ${getOrSetMatches.join(', ')}`
    );
  }
});

test('setAdminSettings is admin-only and hidden from investor views', () => {
  const state = {};
  assert.throws(
    () => applyOperation(state, { op: 'setAdminSettings', masterPin: '9999' }, alice),
    (err) => err instanceof HttpError && err.status === 403
  );
  assert.throws(
    () => applyOperation(state, { op: 'setAdminSettings', masterPin: 'abc' }, admin),
    (err) => err instanceof HttpError && err.status === 400
  );

  applyOperation(state, { op: 'setAdminSettings', masterPin: '4321' }, admin);
  assert.equal(state.adminSettings.masterPin, '4321');

  const investorView = viewFor(state, alice);
  assert.equal('adminSettings' in investorView, false);

  const adminView = viewFor(state, admin);
  assert.equal(adminView.state.adminSettings.masterPin, '4321');
});

test('handleVerifyEmail persists pending and confirmed states into Supabase without issuing login tokens', async () => {
  const userId = 'dddddddd-0000-0000-0000-000000000004';
  const db = {
    profiles: [
      {
        id: userId,
        email: 'investor@valterra.test',
        is_admin: false,
        status: 'active',
        is_verified: true,
        verification_status: 'verified',
        created_at: new Date().toISOString()
      },
      {
        id: admin.id,
        email: admin.email,
        is_admin: true,
        status: 'active',
        is_verified: true,
        verification_status: 'verified',
        created_at: new Date().toISOString()
      }
    ],
    authUsers: {
      [userId]: { id: userId, email: 'investor@valterra.test', user_metadata: {} }
    },
    platformRow: {
      address: JSON.stringify({ userVerifications: {} }),
      updated_at: '2026-11-27T00:00:00.000Z'
    }
  };

  const fakeFetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const u = String(url);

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
      return new Response(JSON.stringify([target]), { status: 200 });
    }

    if (u.includes('/auth/v1/admin/users/') && method === 'GET') {
      const idVal = decodeURIComponent(u.split('/').pop());
      return new Response(JSON.stringify(db.authUsers[idVal] || {}), { status: 200 });
    }

    if (u.includes('/auth/v1/admin/users/') && method === 'PUT') {
      const idVal = decodeURIComponent(u.split('/').pop());
      const body = JSON.parse(init.body);
      db.authUsers[idVal] = db.authUsers[idVal] || { id: idVal, user_metadata: {} };
      db.authUsers[idVal].user_metadata = Object.assign({}, db.authUsers[idVal].user_metadata, body.user_metadata);
      return new Response(JSON.stringify(db.authUsers[idVal]), { status: 200 });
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

  // 1. Fresh signup marks profile & PLATFORM_STATE as pending verification
  const initRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'init_pending', id: userId, email: 'investor@valterra.test' },
    env,
    fetchImpl: fakeFetch
  });
  assert.equal(initRes.status, 200);
  assert.equal(initRes.body.verified, false);
  assert.equal(db.profiles[0].is_verified, false);
  assert.equal(db.profiles[0].verification_status, 'pending');
  assert.equal(JSON.parse(db.platformRow.address).userVerifications[userId], false);

  // 2. Confirming email updates Supabase live storage WITHOUT returning any session/tokens
  const confirmRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', email: 'investor@valterra.test' },
    env,
    fetchImpl: fakeFetch
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.body.success, true);
  assert.equal(confirmRes.body.verified, true);
  assert.equal('session' in confirmRes.body, false);
  assert.equal('access_token' in confirmRes.body, false);
  assert.equal(db.profiles[0].is_verified, true);
  assert.equal(db.profiles[0].verification_status, 'verified');
  assert.equal(db.profiles[0].status, 'active');
  assert.equal(db.authUsers[userId].user_metadata.email_link_verified, true);
  assert.equal(JSON.parse(db.platformRow.address).userVerifications['investor@valterra.test'], true);

  // 3. Cannot modify admin account via email confirm endpoint
  const adminRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', email: admin.email },
    env,
    fetchImpl: fakeFetch
  });
  assert.equal(adminRes.status, 403);
});
