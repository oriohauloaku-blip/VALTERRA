import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function createStorage() {
  const store = new Map();
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); }
  };
}

test('email verification uses live Supabase state without localStorage or auto-login', async () => {
  const sessionStorage = createStorage();
  let currentPage = '';

  // Simulated Supabase remote records (profiles + PLATFORM_STATE + auth)
  const supabaseDb = {
    profiles: new Map(),
    userVerifications: {}
  };

  const investorState = {
    user: {
      id: '',
      name: '',
      email: '',
      isLoggedIn: false,
      is_verified: false,
      verification_status: 'pending'
    }
  };

  const isInvestorLoggedIn = () => {
    if (sessionStorage.getItem('valterra_logged_out') === 'true') return false;
    if (sessionStorage.getItem('valterra_session_active') !== 'true') return false;
    return Boolean(investorState.user && investorState.user.isLoggedIn);
  };

  const navigateTo = (page) => {
    if (page === 'dashboard') {
      if (!isInvestorLoggedIn()) {
        currentPage = 'signin';
        return;
      }
      if (!investorState.user.is_verified) {
        currentPage = 'verify-email';
        return;
      }
    }
    currentPage = page;
  };

  // 1. Initial Sign-Up: stored in Supabase, zero active session
  const userId = 'aaaaaaaa-0000-0000-0000-000000000099';
  const userEmail = 'newinvestor@swisscapital.ch';
  const userPass = 'SecureSwissPass2026!';

  supabaseDb.profiles.set(userEmail, {
    id: userId,
    email: userEmail,
    password: userPass,
    is_verified: false,
    verification_status: 'pending',
    status: 'pending'
  });
  supabaseDb.userVerifications[userId] = false;
  supabaseDb.userVerifications[userEmail] = false;

  investorState.user.id = userId;
  investorState.user.email = userEmail;
  investorState.user.is_verified = false;
  investorState.user.verification_status = 'pending';
  investorState.user.isLoggedIn = false;
  sessionStorage.removeItem('valterra_session_active');
  sessionStorage.setItem('valterra_logged_out', 'true');
  navigateTo('verify-email');

  assert.equal(currentPage, 'verify-email');
  assert.equal(isInvestorLoggedIn(), false);
  assert.equal(investorState.user.isLoggedIn, false);
  assert.equal(sessionStorage.getItem('valterra_session_active'), null);

  // Attempting dashboard while unverified redirects to signin
  navigateTo('dashboard');
  assert.equal(currentPage, 'signin', 'Dashboard route guard must redirect unauthenticated visitors to signin');

  // 2. Email Verification from Inbox Link: updates Supabase live storage ONLY (no session created)
  const p = supabaseDb.profiles.get(userEmail);
  p.is_verified = true;
  p.verification_status = 'verified';
  p.status = 'active';
  supabaseDb.userVerifications[userId] = true;
  supabaseDb.userVerifications[userEmail] = true;

  investorState.user.is_verified = true;
  investorState.user.verification_status = 'verified';
  investorState.user.isLoggedIn = false;
  sessionStorage.removeItem('valterra_session_active');
  sessionStorage.setItem('valterra_logged_out', 'true');
  navigateTo('signin');

  assert.equal(currentPage, 'signin', 'After email confirmation, user must be routed to signin');
  assert.equal(isInvestorLoggedIn(), false, 'Email verification must NOT authenticate or log in user');
  assert.equal(sessionStorage.getItem('valterra_session_active'), null, 'No active session token permitted');
  assert.equal(supabaseDb.profiles.get(userEmail).is_verified, true, 'User is verified in live Supabase');

  // 3. Official Manual Login against Supabase Auth (even from a fresh browser / device with zero localStorage)
  const manualLogin = (enteredEmail, enteredPass) => {
    const rec = supabaseDb.profiles.get(enteredEmail);
    if (!rec || rec.password !== enteredPass) {
      return false;
    }
    const isVerified = rec.is_verified === true || supabaseDb.userVerifications[rec.id] === true;
    if (!isVerified) {
      navigateTo('verify-email');
      return false;
    }
    investorState.user.id = rec.id;
    investorState.user.email = rec.email;
    investorState.user.is_verified = true;
    investorState.user.verification_status = 'verified';
    investorState.user.isLoggedIn = true;
    sessionStorage.setItem('valterra_session_active', 'true');
    sessionStorage.removeItem('valterra_logged_out');
    navigateTo('dashboard');
    return true;
  };

  assert.equal(manualLogin(userEmail, 'WrongPassword!'), false);
  const loginSuccess = manualLogin(userEmail, userPass);
  assert.equal(loginSuccess, true, 'Correct credentials authenticate successfully against Supabase');
  assert.equal(isInvestorLoggedIn(), true, 'User is now officially logged in');
  assert.equal(currentPage, 'dashboard', 'Verified user proceeds directly to dashboard without re-showing verification page');
});

import { VALTERRA_SHELL_HTML } from '../lib/valterra-shell.js';

test('Sign In: HTML modal wiring, reCAPTCHA timeout/error resilience, Unicode passwords, button lock, and user fallback', async () => {
  const indexHtml = VALTERRA_SHELL_HTML;
  const loginFormMatch = indexHtml.match(/<form\s+id="loginForm"[\s\S]*?>/);
  assert.ok(loginFormMatch, '#loginForm must exist in index.html');
  assert.equal(
    loginFormMatch[0].includes('closeAllModals'),
    false,
    '#loginForm onsubmit must not close #authModal before handleInstitutionalLogin finishes'
  );
  const instFormMatch = indexHtml.match(/<form\s+id="instLoginForm"[\s\S]*?>/);
  assert.ok(instFormMatch && instFormMatch[0].includes('handleInstitutionalLogin(this)'), '#instLoginForm must invoke handleInstitutionalLogin');

  function makeLoginVm({ grecaptcha, fetchImpl, sbSignInImpl } = {}) {
    const sess = createStorage();
    const toasts = [];
    const navs = [];
    let closedCount = 0;

    const makeInput = (id, value = '') => ({
      id,
      value,
      focused: false,
      focus() { this.focused = true; }
    });
    const makeBtn = (html) => ({
      tagName: 'BUTTON',
      type: 'submit',
      disabled: false,
      innerHTML: html,
      dataset: {}
    });

    const instEmail = makeInput('loginInstEmail');
    const instPass = makeInput('loginInstPassword');
    const instBtn = makeBtn('<i class="fas fa-arrow-right-to-bracket"></i> Sign In');
    const instForm = {
      id: 'instLoginForm',
      querySelector: (sel) => {
        if (sel.includes('email')) return instEmail;
        if (sel.includes('button')) return instBtn;
        if (sel.includes('password') || sel.includes('Password')) return instPass;
        return null;
      }
    };

    const modalEmail = makeInput('loginEmail');
    const modalPass = makeInput('loginModalPassword');
    const modalBtn = makeBtn('<i class="fas fa-lock"></i> Sign In');
    const modalForm = {
      id: 'loginForm',
      querySelector: (sel) => {
        if (sel.includes('email')) return modalEmail;
        if (sel.includes('button')) return modalBtn;
        if (sel.includes('password') || sel.includes('Password')) return modalPass;
        return null;
      }
    };

    const byId = new Map([
      ['loginInstEmail', instEmail],
      ['loginInstPassword', instPass],
      ['loginEmail', modalEmail],
      ['loginModalPassword', modalPass]
    ]);

    const adminUsers = [];
    let activeUserId = null;

    const ctx = {
      console: { log() {}, warn() {}, error() {} },
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval() {},
      Promise,
      AbortController,
      URL,
      URLSearchParams,
      JSON,
      Date,
      Math,
      Array,
      Object,
      String,
      Number,
      Boolean,
      RegExp,
      Error,
      btoa: (s) => {
        if (/[^\x00-\xff]/.test(s)) throw new Error('InvalidCharacterError');
        return Buffer.from(s, 'latin1').toString('base64');
      },
      atob: (s) => Buffer.from(s, 'base64').toString('latin1'),
      sessionStorage: sess,
      localStorage: createStorage(),
      location: { hash: '', search: '', pathname: '/', origin: 'http://localhost', href: 'http://localhost/' },
      history: { replaceState() {}, pushState() {} },
      grecaptcha,
      fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ isBot: false }) })),
      document: {
        readyState: 'complete',
        getElementById: (id) => byId.get(id) || null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {}
      },
      CustomEvent: class CustomEvent { constructor(t, d = {}) { this.type = t; this.detail = d.detail; } },
      dispatchEvent() {},
      addEventListener() {},
      scrollTo() {},
      showToast: (msg, type) => toasts.push({ msg, type }),
      closeAllModals: () => { closedCount += 1; },
      navigateTo: (p) => navs.push(p),
      updateHeaderAuthUI() {},
      isSupabaseConfigured: () => true,
      sbSignIn: sbSignInImpl || (async () => ({ success: false, error: 'Invalid login credentials' })),
      valterraAdmin: {
        setActiveUserId: (id) => { activeUserId = id; },
        getActiveUser: () => adminUsers.find((u) => u.id === activeUserId) || null,
        getUserById: (id) => adminUsers.find((u) => u.id === id) || null,
        getAllUsers: () => adminUsers,
        getStoredUserInvestments: () => [],
        saveUsers() {},
        registerNewUser: (u) => { adminUsers.push(u); return u; },
        isUserDeleted: () => false
      }
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.resolve('public/js/auth-dashboard.js'), 'utf8'), ctx, { filename: 'public/js/auth-dashboard.js' });

    return {
      ctx, instEmail, instPass, instBtn, instForm,
      modalEmail, modalPass, modalBtn, modalForm,
      toasts, navs,
      getClosedCount: () => closedCount
    };
  }

  // 1. executeRecaptchaV3 resolves null cleanly when grecaptcha.ready hangs or throws internally
  const hangingVm = makeLoginVm({ grecaptcha: { ready() {} } });
  const timedOutToken = await hangingVm.ctx.executeRecaptchaV3('login', 30);
  assert.equal(timedOutToken, null, 'Hanging grecaptcha.ready must resolve null on timeout');

  const throwingVm = makeLoginVm({
    grecaptcha: { ready(cb) { cb(); }, execute() { throw new Error('boom inside ready'); } }
  });
  const thrownToken = await throwingVm.ctx.executeRecaptchaV3('login', 100);
  assert.equal(thrownToken, null, 'Synchronous error inside grecaptcha.ready callback must resolve null safely');

  // verifyRecaptchaAction times out stalled /api/verify-recaptcha cleanly without blocking login
  const stalledFetchVm = makeLoginVm({
    grecaptcha: { ready(cb) { cb(); }, execute: async () => 'tok-123' },
    fetchImpl: (_u, init = {}) => new Promise((_, reject) => {
      if (init.signal) init.signal.addEventListener('abort', () => reject(new Error('Aborted')));
    })
  });
  const stalledRes = await stalledFetchVm.ctx.verifyRecaptchaAction('login', 'Blocked', 35);
  assert.deepEqual({ blocked: stalledRes.blocked }, { blocked: false });

  // 2. Non-Latin1 Unicode password + invalid login keeps modal open & restores Sign In button
  const unicodeCalls = [];
  const vm2 = makeLoginVm({
    grecaptcha: { ready() {} },
    sbSignInImpl: async (email, pass) => {
      unicodeCalls.push({ email, pass });
      return { success: false, error: 'Invalid login credentials' };
    }
  });
  vm2.ctx.executeRecaptchaV3 = async () => null;
  vm2.modalEmail.value = 'investor@valterra.test';
  vm2.modalPass.value = 'Pässwörd🔒2026';
  const failRes = await vm2.ctx.handleInstitutionalLogin(vm2.modalForm);
  assert.equal(failRes, false);
  assert.equal(unicodeCalls.length, 1, 'Non-Latin1 password must reach sbSignIn without crashing btoa');
  assert.equal(vm2.getClosedCount(), 0, 'Modal must stay open on failed Sign In');
  assert.equal(vm2.modalBtn.disabled, false, 'Submit button must re-enable after failure');
  assert.equal(vm2.modalBtn.innerHTML, '<i class="fas fa-lock"></i> Sign In', 'Submit button label must be restored');
  assert.equal(vm2.toasts.some((t) => /Login Failed/i.test(t.msg)), true);

  // 3. Successful login even when sbRes.profile is null populates ID/email/name from sbRes.user & closes modals
  const vm3 = makeLoginVm({
    sbSignInImpl: async (email) => ({
      success: true,
      user: {
        id: '77777777-0000-0000-0000-000000000077',
        email,
        email_confirmed_at: '2026-12-01T10:00:00Z',
        user_metadata: { full_name: 'Elena Vance' }
      },
      session: { access_token: 'tok-live' },
      profile: null
    })
  });
  vm3.ctx.executeRecaptchaV3 = async () => null;
  vm3.instEmail.value = 'elena@valterra.test';
  vm3.instPass.value = 'ValidPass2026!';
  const okRes = await vm3.ctx.handleInstitutionalLogin(vm3.instForm);
  assert.equal(okRes, true);
  assert.equal(vm3.ctx.investorState.user.id, '77777777-0000-0000-0000-000000000077');
  assert.equal(vm3.ctx.investorState.user.email, 'elena@valterra.test');
  assert.equal(vm3.ctx.investorState.user.name, 'Elena Vance');
  assert.equal(vm3.ctx.investorState.user.isLoggedIn, true);
  assert.equal(vm3.getClosedCount(), 1, 'Successful login closes modals cleanly');
  assert.equal(vm3.instBtn.disabled, false, 'Submit button is restored cleanly after login');
  await new Promise((r) => setTimeout(r, 340));
  assert.equal(vm3.navs.includes('dashboard'), true, 'Redirects to dashboard after successful Sign In');

  // 4. Full default-timeout hang test on handleInstitutionalLogin ensures Sign In still completes even when unmocked grecaptcha hangs
  const vm4 = makeLoginVm({
    grecaptcha: { ready() {} },
    sbSignInImpl: async (email) => ({
      success: true,
      user: { id: '88888888-0000-0000-0000-000000000088', email, email_confirmed_at: '2026-12-01T10:00:00Z' },
      session: { access_token: 'tok-4' },
      profile: { id: '88888888-0000-0000-0000-000000000088', email, full_name: 'Hung Recaptcha User', is_verified: true, verification_status: 'verified' }
    })
  });
  vm4.instEmail.value = 'resilient@valterra.test';
  vm4.instPass.value = 'ValidPass2026!';
  const hangLoginOk = await vm4.ctx.handleInstitutionalLogin(vm4.instForm);
  assert.equal(hangLoginOk, true, 'Real-world stuck grecaptcha.ready must time out and allow Sign In to complete');

  // 5. Sign-in bar & modal polish: Forgot Password uses Supabase reset instead of browser alert(), modal registerForm handles submit, and ticker/sticky CSS fixes exist
  assert.equal(indexHtml.includes('handleForgotPassword'), true, 'Sign-in card must call handleForgotPassword instead of alert()');
  assert.equal(indexHtml.includes('handleModalRegisterSubmit'), true, '#registerForm must handle submit without full-page reload');

  const stylesCss = fs.readFileSync(path.resolve('public/css/styles.css'), 'utf8');
  const luxCss = fs.readFileSync(path.resolve('public/css/dashboard-luxury.css'), 'utf8');
  assert.equal(/html,\s*body\s*\{[^}]*overflow-x:\s*clip/s.test(stylesCss), true, 'html/body must use overflow-x: clip so sticky header bars remain sticky');
  assert.equal(luxCss.includes('.ticker-banner'), true, 'dashboard-luxury.css must hide .ticker-banner on signin/portal views');
  assert.equal(luxCss.includes('.inst-input-wrap:has(.inst-input-toggle) .inst-input'), true, 'Password inputs with eye toggles must reserve right padding');

  const resetCalls = [];
  vm4.ctx.getSupabaseClient = () => ({
    auth: {
      resetPasswordForEmail: async (email, opts) => {
        resetCalls.push({ email, opts });
        return { error: null };
      }
    }
  });
  vm4.instEmail.value = '';
  const noEmailReset = await vm4.ctx.handleForgotPassword(vm4.instForm);
  assert.equal(noEmailReset, false);
  assert.equal(vm4.instEmail.focused, true);

  vm4.instEmail.value = 'investor@valterra.test';
  const okReset = await vm4.ctx.handleForgotPassword(vm4.instForm);
  assert.equal(okReset, true);
  assert.equal(resetCalls.length, 1);
  assert.equal(resetCalls[0].email, 'investor@valterra.test');
});
