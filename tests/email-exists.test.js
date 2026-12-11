// Duplicate registration notice: the API returns a structured `email_exists`
// code, the backend client preserves it, and the signup form surfaces
// "This email already exists. Please sign in." inline + by toast, with a
// pre-submit check while the visitor is still typing.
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
    ownKeys(target) { return Array.from(target.keys()); },
    getOwnPropertyDescriptor(target, prop) {
      if (!target.has(prop)) return undefined;
      return { enumerable: true, configurable: true, value: target.get(prop) };
    }
  });
  return { data, proxy };
}

function fakeEl(id = '') {
  return {
    id,
    value: '',
    style: {},
    innerText: '',
    textContent: '',
    children: [],
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    focus() { this.focused = true; },
    addEventListener(evt, fn) { (this._listeners = this._listeners || {})[evt] = fn; },
    click() { const fn = this._listeners && this._listeners.click; if (fn) fn({ preventDefault() {} }); },
    appendChild(child) { this.children.push(child); return child; },
    querySelector(sel) {
      if (sel === 'span') return this._span || null;
      if (sel.includes('data-email-exists-signin')) return this.children.find((c) => c.attrs && c.attrs['data-email-exists-signin']) || null;
      return null;
    }
  };
}

function buildSignupEnv({ registerResponse, checkEmailExists = false }) {
  const backendClientCode = fs.readFileSync(path.resolve('public/js/backend-client.js'), 'utf8');
  const authDashCode = fs.readFileSync(path.resolve('public/js/auth-dashboard.js'), 'utf8');
  const sess = makeBackingStore({});
  const local = makeBackingStore({});

  const kycEmail = fakeEl('kycEmail');
  const kycEmailError = fakeEl('kycEmailError');
  kycEmailError.style.display = 'none';
  kycEmailError._span = fakeEl('kycEmailError-span');
  const fields = {
    kycFullName: fakeEl('kycFullName'),
    kycEmail,
    kycPhone: fakeEl('kycPhone'),
    kycCountry: fakeEl('kycCountry'),
    kycPassword: fakeEl('kycPassword'),
    kycPasswordConfirm: fakeEl('kycPasswordConfirm'),
    kycReferral: fakeEl('kycReferral'),
    kycSelectedPlan: fakeEl('kycSelectedPlan'),
    kycEmailError
  };
  fields.kycFullName.value = 'Existing Investor';
  fields.kycCountry.value = 'United States';
  fields.kycPassword.value = 'SecretPass1!';
  fields.kycPasswordConfirm.value = 'SecretPass1!';

  const toastCalls = [];
  const navCalls = [];
  const fetchCalls = [];

  const windowObj = {
    location: { hash: '', search: '', pathname: '/' },
    sessionStorage: sess.proxy,
    localStorage: local.proxy,
    appNavHistory: ['home'],
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    dispatchEvent: () => {},
    addEventListener: () => {},
    scrollTo: () => {},
    showToast: (msg, kind) => { toastCalls.push({ msg, kind }); },
    closeAllModals: () => {},
    updateHeaderAuthUI: () => {},
    navigateTo: (page) => { navCalls.push(page); },
    history: { replaceState: () => {} },
    createElement: (tag) => fakeEl(tag),
    executeRecaptchaV3: async () => null,
    crypto: { getRandomValues: (a) => a.fill(1) }
  };
  windowObj.window = windowObj;

  const docObj = {
    visibilityState: 'visible',
    getElementById: (id) => fields[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: (tag) => fakeEl(tag)
  };
  windowObj.document = docObj;

  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: (init.method || 'GET').toUpperCase() });
    if (u.includes('/api/auth/check-email')) {
      return new Response(JSON.stringify({ success: true, exists: checkEmailExists }), { status: 200 });
    }
    if (u.includes('/api/auth/register')) {
      return new Response(JSON.stringify(registerResponse.body), { status: registerResponse.status });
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

  return { windowObj, fields, toastCalls, navCalls, fetchCalls, sess };
}

test('duplicate registration shows "This email already exists" notice and stops', async () => {
  const tab = buildSignupEnv({
    registerResponse: {
      status: 409,
      body: { success: false, code: 'email_exists', email: 'taken@valterra.test', error: 'This email already exists. Please sign in.' }
    }
  });
  tab.fields.kycEmail.value = 'taken@valterra.test';

  const result = await tab.windowObj.completeRegistration();

  assert.equal(result, false, 'registration must stop on a duplicate email');
  assert.equal(tab.fields.kycEmailError.style.display, 'block', 'inline notice is shown');
  assert.match(tab.fields.kycEmailError._span.innerText, /This email already exists\. Please sign in\./);
  assert.equal(tab.fields.kycEmail.style.borderColor, '#DC2626', 'email field is highlighted');
  assert.equal(tab.fields.kycEmail.attrs['aria-invalid'], 'true');
  assert.ok(tab.toastCalls.some((t) => /This email already exists/.test(t.msg)), 'toast notice is shown');
  assert.equal(tab.sess.proxy.getItem('valterra_pending_email'), 'taken@valterra.test', 'address is carried to the sign-in form');
  assert.equal(tab.navCalls.includes('verify-email'), false, 'never sent to the verification screen');

  const link = tab.fields.kycEmailError.children.find((c) => c.attrs && c.attrs['data-email-exists-signin']);
  assert.ok(link, 'inline notice carries a Sign in action');
  link.click();
  assert.equal(tab.navCalls[tab.navCalls.length - 1], 'signin');
});

test('typing a taken email shows the notice on blur, before submit', async () => {
  const tab = buildSignupEnv({
    registerResponse: { status: 201, body: { success: true } },
    checkEmailExists: true
  });
  tab.fields.kycEmail.value = 'taken@valterra.test';

  const ok = await tab.windowObj.checkSignupEmailLegitimacy('taken@valterra.test');

  assert.equal(ok, false);
  assert.equal(tab.fields.kycEmailError.style.display, 'block');
  assert.match(tab.fields.kycEmailError._span.innerText, /already exists/i);
  assert.ok(tab.fetchCalls.some((c) => c.url.includes('/api/auth/check-email')), 'pre-submit check was consulted');
});

test('a fresh email is not flagged by the pre-submit check', async () => {
  const tab = buildSignupEnv({
    registerResponse: { status: 201, body: { success: true } },
    checkEmailExists: false
  });
  tab.fields.kycEmail.value = 'free@valterra.test';

  const ok = await tab.windowObj.checkSignupEmailLegitimacy('free@valterra.test');

  assert.equal(ok, true);
  assert.equal(tab.fields.kycEmailError.style.display, 'none');
});
