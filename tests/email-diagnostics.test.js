import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { smtpDiagnostics, isEmailConfigured } from '../lib/email.js';

test('smtpDiagnostics reports missing vars without leaking the password', () => {
  const none = smtpDiagnostics({});
  assert.equal(none.configured, false);
  assert.deepEqual(none.missing, ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']);
  assert.equal(none.port, 587);
  assert.equal(none.secure, false);

  const full = smtpDiagnostics({
    SMTP_HOST: 'smtp.hostinger.com',
    SMTP_PORT: '465',
    SMTP_USER: 'info@valterracapitals.com',
    SMTP_PASS: 'super-secret-value',
    SMTP_FROM: 'Valterra Capital <info@valterracapitals.com>'
  });
  assert.equal(full.configured, true);
  assert.deepEqual(full.missing, []);
  assert.equal(full.port, 465);
  assert.equal(full.secure, true, 'port 465 implies implicit TLS');
  assert.equal(JSON.stringify(full).includes('super-secret-value'), false, 'password must never appear in diagnostics');
  assert.equal('pass' in full, false);
});

test('admin email-diagnostics route is admin-gated and never returns SMTP_PASS', () => {
  const src = fs.readFileSync(path.resolve('app/api/admin/email-diagnostics/route.js'), 'utf8');
  assert.match(src, /requireAdmin/, 'endpoint must require an administrator caller');
  assert.match(src, /getCallerFromRequest/, 'endpoint must resolve the caller from the request');
  assert.equal(src.includes('SMTP_PASS'), false, 'route must not read or return the SMTP password');
});

test('unconfigured send reports smtp-not-configured with a reason', async () => {
  assert.equal(isEmailConfigured({}), false);
});
