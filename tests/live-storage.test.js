// Unit tests for live database storage guarantees and zero-localStorage isolation
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyOperation, viewFor, HttpError } from '../server/core.js';
import { handleVerifyEmail } from '../server/verify-email.js';
import { createFakeDb } from './helpers/fake-db.js';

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
    'public/js/backend-client.js',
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

test('handleVerifyEmail persists pending and confirmed states without issuing login tokens', async () => {
  const userId = 'dddddddd-0000-0000-0000-000000000004';
  const world = createFakeDb({
    users: [
      {
        id: userId,
        email: 'investor@valterra.test',
        is_admin: false,
        status: 'pending',
        is_verified: false,
        verification_status: 'pending',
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
    platform_state: { userVerifications: {} }
  });

  // 1. Fresh signup marks the account & PLATFORM_STATE as pending verification
  const initRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'init_pending', id: userId, email: 'investor@valterra.test' },
    env: {},
    db: world.db
  });
  assert.equal(initRes.status, 200);
  assert.equal(initRes.body.verified, false);
  let stored = world.tables.users.find((u) => u.id === userId);
  assert.equal(stored.is_verified, false);
  assert.equal(stored.verification_status, 'pending');
  assert.equal(world.platformState.userVerifications[userId], false);

  // 2. Confirming the email updates live storage WITHOUT returning any session/tokens
  const confirmRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', email: 'investor@valterra.test' },
    env: {},
    db: world.db
  });
  assert.equal(confirmRes.status, 200);
  assert.equal(confirmRes.body.success, true);
  assert.equal(confirmRes.body.verified, true);
  assert.equal('session' in confirmRes.body, false);
  assert.equal('access_token' in confirmRes.body, false);
  assert.equal('token' in confirmRes.body, false);

  stored = world.tables.users.find((u) => u.id === userId);
  assert.equal(stored.is_verified, true);
  assert.equal(stored.verification_status, 'verified');
  assert.equal(stored.status, 'active');
  assert.equal(world.platformState.userVerifications['investor@valterra.test'], true);
  assert.equal(world.tables.sessions.length, 0, 'no session row is created by verification');

  // 3. An administrator account cannot be modified through the email confirm endpoint
  const adminRes = await handleVerifyEmail({
    method: 'POST',
    body: { action: 'confirm', email: admin.email },
    env: {},
    db: world.db
  });
  assert.equal(adminRes.status, 403);
});
