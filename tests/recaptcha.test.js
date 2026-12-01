// Unit tests for server/recaptcha.js. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleVerifyRecaptcha } from '../server/recaptcha.js';

const google = (data) => async () => ({ json: async () => data });
const env = { RECAPTCHA_SECRET_KEY: 'test-secret' };
const quiet = (fn) => async () => {
  const orig = console.error;
  console.error = () => {};
  try { await fn(); } finally { console.error = orig; }
};

test('a good score passes', async () => {
  const r = await handleVerifyRecaptcha({ token: 't', env, fetchImpl: google({ success: true, score: 0.9 }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.isBot, false);
  assert.equal(r.body.verified, true);
});

test('a low score from Google is a bot', async () => {
  const r = await handleVerifyRecaptcha({ token: 't', env, fetchImpl: google({ success: true, score: 0.1 }) });
  assert.equal(r.status, 403);
  assert.equal(r.body.isBot, true);
});

test('missing secret on the host does not block visitors', quiet(async () => {
  let called = false;
  const r = await handleVerifyRecaptcha({ token: 't', env: {}, fetchImpl: async () => { called = true; } });
  assert.equal(called, false);
  assert.equal(r.status, 200);
  assert.equal(r.body.isBot, false);
  assert.equal(r.body.reason, 'server-misconfigured');
}));

test('a wrong secret does not block visitors', quiet(async () => {
  const r = await handleVerifyRecaptcha({ token: 't', env, fetchImpl: google({ success: false, 'error-codes': ['invalid-input-secret'] }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.isBot, false);
  assert.equal(r.body.reason, 'server-misconfigured');
}));

test('a token Google rejects (key mismatch, expired) does not block visitors', quiet(async () => {
  const r = await handleVerifyRecaptcha({ token: 't', env, fetchImpl: google({ success: false, 'error-codes': ['invalid-input-response'] }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.isBot, false);
  assert.equal(r.body.reason, 'token-rejected');
}));

test('Google being unreachable does not block visitors', quiet(async () => {
  const r = await handleVerifyRecaptcha({ token: 't', env, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(r.status, 200);
  assert.equal(r.body.isBot, false);
}));

test('missing token is a 400 but not a bot verdict', async () => {
  const r = await handleVerifyRecaptcha({ token: '', env, fetchImpl: google({}) });
  assert.equal(r.status, 400);
  assert.equal(r.body.isBot, false);
});

test('the secret is never echoed back', async () => {
  const r = await handleVerifyRecaptcha({ token: 't', env, fetchImpl: google({ success: true, score: 0.9 }) });
  assert.ok(!JSON.stringify(r.body).includes('test-secret'));
});
