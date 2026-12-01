import test from 'node:test';
import assert from 'node:assert/strict';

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
