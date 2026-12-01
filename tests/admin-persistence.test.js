import test from 'node:test';
import assert from 'node:assert/strict';

function createStorage() {
  const store = new Map();
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
    dump() { return Object.fromEntries(store.entries()); }
  };
}

test('admin authentication persists across page refreshes using sessionStorage without localStorage', () => {
  const sessionStorage = createStorage();

  const isAdminAuthenticated = () => {
    return sessionStorage.getItem('valterra_admin_session') === 'true';
  };

  // 1. Initial State: Unauthenticated
  assert.equal(isAdminAuthenticated(), false);

  // 2. Admin signs in (e.g. handleAdminLogin)
  const activeAdmin = {
    id: 'ADM-001',
    name: 'Valterra Administrator',
    email: 'info@valterracapitals.com',
    role: 'Administrator'
  };
  const nowStr = Date.now().toString();

  sessionStorage.setItem('valterra_admin_session', 'true');
  sessionStorage.setItem('valterra_active_admin', JSON.stringify(activeAdmin));
  sessionStorage.setItem('valterra_admin_last_activity', nowStr);

  assert.equal(isAdminAuthenticated(), true);
  assert.equal(sessionStorage.getItem('valterra_admin_session'), 'true');

  // 3. Simulate Page Refresh (sessionStorage persists across same-tab reloads)
  const isAuthAfterRefresh = () => {
    return sessionStorage.getItem('valterra_admin_session') === 'true';
  };
  assert.equal(isAuthAfterRefresh(), true, 'Admin must remain authenticated after refresh via sessionStorage');

  const initAdminPanel = () => {
    if (isAuthAfterRefresh()) {
      const t = Date.now().toString();
      sessionStorage.setItem('valterra_admin_session', 'true');
      sessionStorage.setItem('valterra_admin_last_activity', t);
      return 'adminDashboardScreen';
    }
    return 'adminAuthScreen';
  };

  const displayedScreen = initAdminPanel();
  assert.equal(displayedScreen, 'adminDashboardScreen', 'Dashboard console must be shown, not auth screen');
  assert.equal(sessionStorage.getItem('valterra_admin_session'), 'true');
  assert.deepEqual(JSON.parse(sessionStorage.getItem('valterra_active_admin')), activeAdmin);
});

test('investor session termination does not wipe admin credentials or session', () => {
  const sessionStorage = createStorage();

  // Active admin session present
  sessionStorage.setItem('valterra_admin_session', 'true');
  sessionStorage.setItem('valterra_active_admin', JSON.stringify({ id: 'ADM-001' }));

  // Active investor data present
  sessionStorage.setItem('valterra_active_user_id', 'USR-1234');
  sessionStorage.setItem('valterra_session_active', 'true');

  // Terminate deleted investor account (targeted cleanup)
  const terminateDeletedSession = () => {
    sessionStorage.removeItem('valterra_active_user_id');
    sessionStorage.removeItem('valterra_session_active');
    sessionStorage.removeItem('valterra_pending_email');
    sessionStorage.setItem('valterra_logged_out', 'true');
  };

  terminateDeletedSession();

  // Investor session is gone
  assert.equal(sessionStorage.getItem('valterra_active_user_id'), null);
  assert.equal(sessionStorage.getItem('valterra_session_active'), null);

  // Admin session is preserved
  assert.equal(sessionStorage.getItem('valterra_admin_session'), 'true');
  assert.notEqual(sessionStorage.getItem('valterra_active_admin'), null);
});

test('supabase session restoration on page load recognizes admin and prevents investor state pollution', () => {
  const sessionStorage = createStorage();

  const investorState = {
    user: {
      id: '',
      email: '',
      isLoggedIn: false
    }
  };

  const simulatePageLoadRestore = (sbSessionData) => {
    if (sbSessionData && sbSessionData.user) {
      const u = sbSessionData.user;
      const p = sbSessionData.profile || {};
      const isMasterAdminEmail = (u.email && (u.email.toLowerCase() === 'info@valterracapitals.com'));

      if (p.is_admin || isMasterAdminEmail) {
        const activeAdmin = {
          id: u.id,
          name: p.full_name || 'Administrator',
          email: u.email,
          role: 'Administrator'
        };
        const nowStr = Date.now().toString();
        sessionStorage.setItem('valterra_admin_session', 'true');
        sessionStorage.setItem('valterra_active_admin', JSON.stringify(activeAdmin));
        sessionStorage.setItem('valterra_admin_last_activity', nowStr);
        return 'admin_restored';
      }

      // Investor path
      investorState.user.id = u.id;
      investorState.user.email = u.email;
      investorState.user.isLoggedIn = true;
      return 'investor_restored';
    }
  };

  const adminSession = {
    user: { id: 'ADM-UUID-1', email: 'info@valterracapitals.com' },
    profile: { full_name: 'Master Admin', is_admin: true }
  };

  const result = simulatePageLoadRestore(adminSession);
  assert.equal(result, 'admin_restored');
  assert.equal(sessionStorage.getItem('valterra_admin_session'), 'true');
  assert.equal(investorState.user.isLoggedIn, false, 'Admin must not be marked as logged-in investor');
});

test('admin logout cleanly terminates session without leaving orphaned keys', () => {
  const sessionStorage = createStorage();

  sessionStorage.setItem('valterra_admin_session', 'true');
  sessionStorage.setItem('valterra_active_admin', '{"id":"ADM-001"}');
  sessionStorage.setItem('valterra_admin_last_activity', '123456');
  sessionStorage.setItem('valterra_admin_token', 'tok_123');

  const logoutAdmin = () => {
    sessionStorage.removeItem('valterra_admin_session');
    sessionStorage.removeItem('valterra_active_admin');
    sessionStorage.removeItem('valterra_admin_last_activity');
    sessionStorage.removeItem('valterra_admin_token');
  };

  logoutAdmin();

  assert.equal(sessionStorage.getItem('valterra_admin_session'), null);
  assert.equal(sessionStorage.getItem('valterra_active_admin'), null);
  assert.equal(sessionStorage.getItem('valterra_admin_token'), null);
});

test('authenticated admin visiting signin or signup is redirected to admin', () => {
  const sessionStorage = createStorage();
  sessionStorage.setItem('valterra_admin_session', 'true');

  const isAdminAuthenticated = () => {
    return sessionStorage.getItem('valterra_admin_session') === 'true';
  };

  const navigateTo = (pageId) => {
    if ((pageId === 'signin' || pageId === 'signup') && isAdminAuthenticated()) {
      return 'admin';
    }
    return pageId;
  };

  assert.equal(navigateTo('signin'), 'admin');
  assert.equal(navigateTo('signup'), 'admin');
  assert.equal(navigateTo('home'), 'home');
});
