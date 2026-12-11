/**
 * ============================================================================
 * VALTERRA CAPITAL | BACKEND CLIENT
 * ============================================================================
 * Talks to the platform's own Next.js API (PostgreSQL + session auth).
 *
 * The `sb*` names are kept as legacy aliases because the dashboard scripts
 * were written against them; they now call /api/auth/* and /api/* instead of
 * a hosted backend SDK. New code should prefer the `auth*` names.
 * ============================================================================
 */

(function () {
  'use strict';

  const SESSION_KEY = 'valterra_session_token';
  const USER_KEY = 'valterra_session_user';
  const COOKIE_SENTINEL = 'cookie-session';

  let cookieSession = false;

  function readSession(key) {
    try { return window.sessionStorage ? window.sessionStorage.getItem(key) : null; } catch (e) { return null; }
  }
  function writeSession(key, value) {
    try {
      if (!window.sessionStorage) return;
      if (value === null || value === undefined) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, String(value));
    } catch (e) {}
  }

  function getToken() {
    return readSession(SESSION_KEY) || '';
  }
  function setToken(token) {
    writeSession(SESSION_KEY, token || null);
  }
  function getStoredUser() {
    try { return JSON.parse(readSession(USER_KEY) || 'null'); } catch (e) { return null; }
  }
  function setStoredUser(user) {
    writeSession(USER_KEY, user ? JSON.stringify(user) : null);
  }

  function clearLocalSession() {
    setToken('');
    setStoredUser(null);
    cookieSession = false;
  }

  function shapeUser(profile) {
    if (!profile) return null;
    return {
      id: profile.id,
      email: profile.email,
      user_metadata: {
        full_name: profile.full_name,
        phone: profile.phone,
        selected_plan: profile.selected_plan,
        tier: profile.tier,
        is_verified: profile.is_verified,
        verification_status: profile.verification_status
      }
    };
  }

  async function request(path, init) {
    const options = Object.assign({}, init || {});
    // Always send cookies: Neon Auth session lives in httpOnly __Secure-
    // cookies, and the server bridge resolves the caller from them
    // (legacy bearer token still sent when present during cutover).
    if (options.credentials === undefined) options.credentials = 'include';
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    options.headers = headers;
    if (options.body !== undefined && typeof options.body !== 'string') {
      options.body = JSON.stringify(options.body);
    }
    return fetch(path, options);
  }

  async function readJson(res) {
    try { return await res.json(); } catch (e) { return {}; }
  }

  // ==========================================================================
  // AUTHENTICATION
  // ==========================================================================

  window.authSignUp = async function (email, password, { fullName, phone, selectedPlan, referralCode } = {}) {
    try {
      const res = await request('/api/auth/register', {
        method: 'POST',
        body: {
          email,
          password,
          full_name: fullName,
          phone,
          selected_plan: selectedPlan,
          referral_code: referralCode
        }
      });
      const data = await readJson(res);
      if (!res.ok || !data.success) {
        return {
          success: false,
          error: data.error || 'Registration failed',
          code: data.code || '',
          status: res.status,
          email: data.email || email
        };
      }
      return { success: true, user: data.user, session: null, verification_required: true };
    } catch (err) {
      return { success: false, error: err.message || 'Registration failed' };
    }
  };

  // Sign in via Neon Auth (cookies set by the catch-all proxy), then load
  // the app profile through the bridge. Falls back to legacy login.
  // Neon Auth intermittently returns 502 NETWORK_DNS (flaky DNS) — retry
  // transient 5xx/network failures before giving up.
  async function neonSignInWithRetry(email, password) {
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await request('/api/auth/sign-in/email', { method: 'POST', body: { email, password } });
        const data = await readJson(res);
        if (res.ok && data && data.user) return { ok: true, res, data };
        const code = data && data.code;
        const transient = res.status >= 500 || code === 'NETWORK_DNS';
        if (!transient) return { ok: false, res, data };
        lastErr = { res, data };
      } catch (err) {
        lastErr = { error: err };
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
    return { ok: false, res: lastErr && lastErr.res, data: lastErr && lastErr.data, error: lastErr && lastErr.error };
  }

  window.authSignIn = async function (email, password) {
    try {
      const neon = await neonSignInWithRetry(email, password);
      const res = neon.res;
      const data = neon.data;
      if (res.ok && data && data.user) {
        const me = await window.authGetCurrentUser().catch(() => null);
        if (me && me.profile) {
          cookieSession = true;
          return { success: true, user: me.user, session: me.session, profile: me.profile };
        }
        // Neon session exists but no app profile yet: treat as signed in
        // with the Neon identity (bridge creates the row on next call).
        cookieSession = true;
        setStoredUser({ id: data.user.id, email: data.user.email, full_name: data.user.name });
        return { success: true, user: shapeUser({ id: data.user.id, email: data.user.email }), session: { access_token: COOKIE_SENTINEL, user: shapeUser(data.user) }, profile: null };
      }
      // Legacy fallback (accounts not yet migrated to Neon Auth).
      const legacyRes = await request('/api/auth/login', { method: 'POST', body: { email, password } });
      const legacy = await readJson(legacyRes);
      if (!legacyRes.ok || !legacy.success) {
        const msg = (data && (data.message || data.error)) || legacy.error || 'Invalid email or password';
        return { success: false, error: msg, code: legacy.code, user: legacy.user };
      }
      setToken(legacy.token);
      setStoredUser(legacy.user);
      cookieSession = false;
      return {
        success: true,
        user: shapeUser(legacy.user),
        session: { access_token: legacy.token, user: shapeUser(legacy.user), expires_at: legacy.expires_at },
        profile: legacy.profile
      };
    } catch (err) {
      return { success: false, error: err.message || 'Sign in failed' };
    }
  };

  window.authSignOut = async function () {
    clearLocalSession();
    try { await request('/api/auth/sign-out', { method: 'POST' }); } catch (e) {}
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } catch (e) {}
    return { success: true };
  };

  window.authResendVerification = async function (email) {
    if (!email) return { success: false, error: 'No email address to send to.' };
    try {
      const res = await request('/api/auth/resend-verification', { method: 'POST', body: { email } });
      const data = await readJson(res);
      return res.ok && data.success ? { success: true } : { success: false, error: data.error || 'Could not send the email.' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  window.authGetCurrentUser = async function () {
    try {
      const res = await request('/api/auth/me', { method: 'GET', cache: 'no-store' });
      if (!res.ok) return null;
      const data = await readJson(res);
      if (!data.success || !data.user) return null;
      setStoredUser(data.user);
      if (!getToken()) cookieSession = true;
      return {
        user: shapeUser(data.user),
        session: { access_token: getToken() || COOKIE_SENTINEL, user: shapeUser(data.user) },
        profile: data.profile
      };
    } catch (e) {
      return null;
    }
  };

  window.authGetProfile = async function () {
    try {
      const res = await request('/api/profile', { method: 'GET', cache: 'no-store' });
      if (!res.ok) return null;
      const data = await readJson(res);
      return data.profile || null;
    } catch (e) {
      return null;
    }
  };

  window.authUpdateProfile = async function ({ fullName, phone } = {}) {
    try {
      const body = {};
      if (fullName !== undefined) body.full_name = fullName;
      if (phone !== undefined) body.phone = phone;
      const res = await request('/api/profile', { method: 'PATCH', body });
      const data = await readJson(res);
      if (!res.ok || !data.success) return { success: false, error: data.error || 'Update failed' };
      setStoredUser(data.profile);
      return { success: true, profile: data.profile };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  window.authChangePassword = async function (currentPassword, newPassword) {
    try {
      const res = await request('/api/auth/change-password', {
        method: 'POST',
        body: { current_password: currentPassword, new_password: newPassword }
      });
      const data = await readJson(res);
      if (!res.ok || !data.success) return { success: false, error: data.error || 'Could not change the password' };
      clearLocalSession();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  window.authForgotPassword = async function (email) {
    try {
      const res = await request('/api/auth/forgot-password', { method: 'POST', body: { email } });
      const data = await readJson(res);
      return res.ok && data.success ? { success: true } : { success: false, error: data.error || 'Could not send the reset email' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  // ==========================================================================
  // DATA
  // ==========================================================================

  window.authGetWallets = async function () {
    try {
      const res = await request('/api/wallets', { method: 'GET', cache: 'no-store' });
      if (!res.ok) return null;
      const data = await readJson(res);
      return Array.isArray(data.wallets) ? data.wallets : null;
    } catch (e) {
      return null;
    }
  };

  window.authGetTransactions = async function () {
    try {
      const res = await request('/api/transactions', { method: 'GET', cache: 'no-store' });
      if (!res.ok) return [];
      const data = await readJson(res);
      return Array.isArray(data.transactions) ? data.transactions : [];
    } catch (e) {
      return [];
    }
  };

  window.authSubmitTransaction = async function (payload) {
    try {
      const res = await request('/api/transactions', { method: 'POST', body: payload });
      const data = await readJson(res);
      if (!res.ok || !data.success) return { success: false, error: data.error || 'Could not submit the request' };
      return { success: true, transaction: data.transaction };
    } catch (err) {
      return { success: false, error: err.message };
    }
  };

  // ==========================================================================
  // SESSION TOKEN HELPERS
  // ==========================================================================

  window.getSupabaseAccessToken = async function (forceRefresh) {
    const token = getToken();
    if (token && !forceRefresh) return token;
    if (cookieSession && !forceRefresh) return COOKIE_SENTINEL;
    // forceRefresh: the server just rejected the stored token, so re-read the
    // session (it may have been rotated by another tab, or be cookie-only).
    const current = await window.authGetCurrentUser();
    if (current) return getToken() || COOKIE_SENTINEL;
    if (token) {
      // The server no longer recognises this token; drop it so the next call
      // does not keep replaying a dead credential.
      clearLocalSession();
    }
    return null;
  };

  window.hasSupabaseSession = async function () {
    return Boolean(await window.getSupabaseAccessToken(false));
  };

  // ==========================================================================
  // AUTHENTICATED API WRAPPER
  // ==========================================================================

  function isProtectedApiRequest(path, init) {
    const urlPath = String(path || '').split('?')[0];
    const method = String((init && init.method) || 'GET').toUpperCase();
    if (method === 'OPTIONS') return false;
    if (urlPath === '/api/platform-state' || urlPath === '/api/update-wallet') return true;
    if (urlPath === '/api/admin-users') {
      if (method !== 'POST') return true;
      let parsed = init && init.body;
      if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed); } catch (e) { parsed = {}; }
      }
      const isPublicSignup = Boolean(parsed && (parsed.action === 'create' || (!parsed.id && parsed.email)));
      return !isPublicSignup;
    }
    return false;
  }

  window.valterraApi = async function (path, init) {
    const options = Object.assign({}, init || {});
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    const needsAuth = isProtectedApiRequest(path, options);
    const token = await window.getSupabaseAccessToken(false);

    if (!token && needsAuth) {
      return new Response(JSON.stringify({ success: false, error: 'Authentication required' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    if (token && token !== COOKIE_SENTINEL) headers.Authorization = `Bearer ${token}`;
    options.headers = headers;
    if (options.body !== undefined && typeof options.body !== 'string') {
      options.body = JSON.stringify(options.body);
    }

    let res = await fetch(path, options);
    if (res.status === 401 && token && !options._retried) {
      // The token may have been rotated by another tab, or the session may have
      // expired. Re-read it once and retry; a second 401 is final.
      const freshToken = await window.getSupabaseAccessToken(true);
      if (freshToken) {
        const retryOptions = Object.assign({}, options, {
          _retried: true,
          headers: Object.assign({}, headers, freshToken === COOKIE_SENTINEL ? {} : { Authorization: `Bearer ${freshToken}` })
        });
        if (freshToken === COOKIE_SENTINEL) delete retryOptions.headers.Authorization;
        res = await fetch(path, retryOptions);
      }
    }
    return res;
  };

  window.valterraPlatform = {
    async get() {
      try {
        const token = await window.getSupabaseAccessToken(false);
        if (!token) return null;
        const res = await window.valterraApi('/api/platform-state', { method: 'GET', cache: 'no-store' });
        if (!res.ok) return null;
        return await res.json();
      } catch (e) {
        return null;
      }
    },
    async apply(ops) {
      const list = Array.isArray(ops) ? ops : [ops];
      try {
        const token = await window.getSupabaseAccessToken(false);
        if (!token) {
          return { success: false, status: 401, error: 'Authentication required' };
        }
        const res = await window.valterraApi('/api/platform-state', { method: 'POST', body: { ops: list } });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          console.warn('Platform state write rejected:', res.status, body.error || '');
          return Object.assign({ success: false, status: res.status }, body);
        }
        return body;
      } catch (e) {
        console.warn('Platform state write failed:', e);
        return { success: false, error: e.message };
      }
    }
  };

  window.valterraNewId = function (prefix) {
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const bytes = new Uint8Array(10);
    const cryptoObj = (typeof window !== 'undefined' && (window.crypto || window.msCrypto)) || (typeof globalThis !== 'undefined' && globalThis.crypto);
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      cryptoObj.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    let out = '';
    bytes.forEach((b) => { out += alphabet[b % alphabet.length]; });
    return `${prefix}-${out}`;
  };

  window.ensureAdminSupabaseSession = async function (email, password) {
    try {
      const current = await window.authGetCurrentUser();
      if (current && current.profile && current.profile.is_admin === true) {
        if (!email || String(current.user.email || '').toLowerCase() === String(email).trim().toLowerCase()) {
          return true;
        }
      }
      if (!password) {
        if (window.adoptExistingSupabaseSession && await window.adoptExistingSupabaseSession(email)) return true;
        return false;
      }
      const res = await window.authSignIn(email, password);
      if (res && res.success && res.profile && res.profile.is_admin === true) return true;
      if (res && res.success && (!res.profile || res.profile.is_admin !== true)) {
        await window.authSignOut().catch(() => {});
      }
    } catch (e) {}
    if (window.showToast) {
      window.showToast('Console opened, but live database changes need an administrator account.', 'warning');
    }
    return false;
  };

  window.adoptExistingSupabaseSession = async function (email) {
    try {
      const current = await window.authGetCurrentUser();
      if (!current || !current.profile || current.profile.is_admin !== true) return false;
      const sessionEmail = String((current.user && current.user.email) || '').trim().toLowerCase();
      if (email && sessionEmail && sessionEmail !== String(email).trim().toLowerCase()) return false;
      return true;
    } catch (e) {
      return false;
    }
  };

  // ==========================================================================
  // CROSS-TAB BUS
  // ==========================================================================

  let syncBus = null;
  try {
    if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
      syncBus = new window.BroadcastChannel('valterra_realtime_bus');
    }
  } catch (e) {}

  window.valterraBroadcast = function (type, payload) {
    if (!type) return;
    try {
      window.dispatchEvent(new CustomEvent('valterra_bus_event', { detail: { type, payload } }));
      if (type === 'action_queue_updated') {
        window.dispatchEvent(new CustomEvent('valterra_action_queue_updated', { detail: payload }));
      }
    } catch (e) {}
    try {
      if (syncBus) syncBus.postMessage({ type, payload });
    } catch (e) {}
  };

  window.getValterraSyncBus = function () {
    return syncBus;
  };

  // ==========================================================================
  // LEGACY ALIASES (dashboard scripts were written against these names)
  // ==========================================================================

  window.sbSignUp = window.authSignUp;
  window.sbSignIn = window.authSignIn;
  window.sbSignOut = window.authSignOut;
  window.sbResendConfirmation = window.authResendVerification;
  window.sbGetCurrentUser = window.authGetCurrentUser;
  window.sbGetProfile = async function () { return window.authGetProfile(); };
  window.sbUpdateProfile = async function (_userId, { fullName, phone } = {}) {
    return window.authUpdateProfile({ fullName, phone });
  };
  window.sbGetSystemWallets = window.authGetWallets;
  window.sbGetTransactions = window.authGetTransactions;
  window.sbSubmitDeposit = async function ({ amount, currency, txHash, notes } = {}) {
    return window.authSubmitTransaction({ type: 'deposit', amount, currency, tx_hash: txHash, notes });
  };
  window.sbSubmitWithdrawal = async function ({ amount, currency, walletAddress } = {}) {
    return window.authSubmitTransaction({ type: 'withdrawal', amount, currency, wallet_address: walletAddress });
  };

  // There is no direct database client in the browser any more. Callers that
  // used to fall back to one now use the authenticated API above.
  window.getSupabaseClient = function () { return null; };
  window.isSupabaseConfigured = function () { return true; };

  window.getInitialAuthCallback = function () {
    try {
      const params = new URLSearchParams(window.location.search || '');
      return {
        verified: params.get('verified') === '1',
        error: params.get('error') || '',
        email: params.get('email') || '',
        isRecovery: false,
        isEmailConfirm: params.get('verified') === '1',
        handled: false
      };
    } catch (e) {
      return null;
    }
  };
})();
