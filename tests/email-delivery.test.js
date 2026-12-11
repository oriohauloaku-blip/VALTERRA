// Email delivery plumbing: verification links must use the request origin
// (a localhost signup must not be emailed a production link, and vice
// versa), and the browser "SMTP dispatcher" must trigger the real server
// send instead of generating an OTP that never leaves the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { verificationLink, passwordResetLink } from '../lib/email.js';

const PROD_ENV = { APP_URL: 'https://www.valterracapitals.com' };

test('verification link follows the request origin for local signups', () => {
  assert.equal(
    verificationLink('tok123', PROD_ENV, 'http://localhost:3000'),
    'http://localhost:3000/api/auth/verify-email?token=tok123'
  );
});

test('verification link uses APP_URL in production', () => {
  assert.equal(
    verificationLink('tok123', PROD_ENV, 'https://www.valterracapitals.com'),
    'https://www.valterracapitals.com/api/auth/verify-email?token=tok123'
  );
  assert.equal(
    verificationLink('tok123', PROD_ENV),
    'https://www.valterracapitals.com/api/auth/verify-email?token=tok123'
  );
});

test('password reset link follows the same origin rule', () => {
  assert.match(
    passwordResetLink('tok123', PROD_ENV, 'http://localhost:3000'),
    /^http:\/\/localhost:3000\/signin\?reset_token=tok123$/
  );
});

test('browser SMTP service dispatches through the server endpoint and reports failure honestly', async () => {
  const code = fs.readFileSync(path.resolve('public/js/smtp-service.js'), 'utf8');
  const fetchCalls = [];
  let resendOk = true;

  const el = () => ({ style: {}, innerText: '', addEventListener: () => {} });
  const windowObj = {
    document: { getElementById: () => null, createElement: () => el() },
    location: { origin: 'https://www.valterracapitals.com' },
    showToast: () => {}
  };
  windowObj.window = windowObj;

  const context = {
    window: windowObj,
    document: windowObj.document,
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setInterval: () => 0,
    clearInterval: () => {},
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url: String(url), method: init.method || 'GET', body: init.body });
      return new Response(
        JSON.stringify(resendOk ? { success: true } : { success: false, error: 'SMTP down' }),
        { status: resendOk ? 200 : 502 }
      );
    }
  };
  vm.runInNewContext(code, context, { filename: 'js/smtp-service.js' });

  const svc = windowObj.valterraSMTP;
  assert.equal(typeof svc.sendActivationEmail, 'function');

  const okResult = await svc.sendActivationEmail('Test User', 'investor@example.com');
  assert.ok(okResult, 'returns a code handle when the server accepted the dispatch');
  assert.ok(
    fetchCalls.some((c) => c.url.includes('/api/auth/resend-verification') && c.body.includes('investor@example.com')),
    'must call the server resend-verification endpoint'
  );

  fetchCalls.length = 0;
  resendOk = false;
  const failResult = await svc.sendActivationEmail('Test User', 'investor@example.com');
  assert.equal(failResult, null, 'must not fake success when the server dispatch fails');
});
