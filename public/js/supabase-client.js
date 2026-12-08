/**
 * ============================================================================
 * VALTERRA CAPITAL | SUPABASE BACKEND CLIENT SERVICE
 * ============================================================================
 * Handles Authentication, Realtime Database Sync, User Profiles,
 * Investments, and Financial Transactions via Supabase.
 * ============================================================================
 */

(function () {
  'use strict';

  // 1. SUPABASE CONFIGURATION
  const sanitizeUrl = (u) => {
    return (u || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  };

  const SUPABASE_CONFIG = {
    url: sanitizeUrl(
      window.ENV_SUPABASE_URL ||
      window.NEXT_PUBLIC_SUPABASE_URL ||
      'https://nhindofyuxoyojanqrib.supabase.co'
    ),
    anonKey:
      window.ENV_SUPABASE_ANON_KEY ||
      window.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      'sb_publishable_vkKHDjxRNwKAVL4cjD_QMw_-IE29npr',
  };

  // Expose config globally so it can be updated or inspected
  window.SUPABASE_CONFIG = SUPABASE_CONFIG;

  // Check if credentials have been populated
  const isConfigured = () => {
    const url = (SUPABASE_CONFIG.url || '').toLowerCase();
    const key = (SUPABASE_CONFIG.anonKey || '').toLowerCase();
    return (
      url &&
      !url.includes('your_project_id') &&
      !url.includes('your-project-id') &&
      key &&
      !key.includes('your_supabase_anon') &&
      !key.includes('your-anon-key')
    );
  };

  let client = null;

  // Capture confirmation callback URL params synchronously before GoTrueClient clears them
  function parseQueryMap(raw) {
    const out = {};
    const str = String(raw || '').replace(/^[?#]/, '');
    if (!str) return out;
    str.split('&').forEach((part) => {
      if (!part) return;
      const eqIdx = part.indexOf('=');
      const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
      const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1);
      try {
        out[decodeURIComponent(rawKey).toLowerCase()] = decodeURIComponent(rawVal.replace(/\+/g, ' '));
      } catch (e) {
        out[rawKey.toLowerCase()] = rawVal;
      }
    });
    return out;
  }

  const INITIAL_AUTH_CALLBACK = (function captureInitialAuthCallback() {
    try {
      if (typeof window === 'undefined' || !window.location) return null;
      const rawHash = String(window.location.hash || '');
      const rawSearch = String(window.location.search || '');
      const hashBody = rawHash.replace(/^#\/?/, '');
      const qIdx = hashBody.indexOf('?');
      const hashQueryPart = qIdx !== -1 ? hashBody.slice(qIdx + 1) : (hashBody.includes('=') ? hashBody : '');
      const hashParams = parseQueryMap(hashQueryPart);
      const searchParams = parseQueryMap(rawSearch);
      const type = (hashParams.type || searchParams.type || '').toLowerCase();
      const code = searchParams.code || '';
      const tokenHash = searchParams.token_hash || hashParams.token_hash || '';
      const accessToken = hashParams.access_token || '';
      const isRecovery = type === 'recovery';
      const isConfirmHash = /^#\/?(?:confirm-email|confirm)(?:[?&/]|$)/i.test(rawHash);
      const isEmailType = type === 'signup' || type === 'email_confirmation' || type === 'email' || type === 'email_change';
      const isEmailConfirm = !isRecovery && (
        isConfirmHash ||
        isEmailType ||
        Boolean(code) ||
        Boolean(tokenHash) ||
        Boolean(accessToken && !type)
      );
      return {
        rawHash,
        rawSearch,
        type,
        code,
        tokenHash,
        accessToken,
        email: searchParams.email || hashParams.email || '',
        isRecovery,
        isEmailConfirm,
        handled: false
      };
    } catch (e) {
      return null;
    }
  })();

  window.getInitialAuthCallback = function () {
    return INITIAL_AUTH_CALLBACK;
  };

  // Initialize Supabase Client
  function initSupabase() {
    if (!window.supabase) {
      console.warn('⚠️ Supabase JS library not loaded yet.');
      return null;
    }
    if (!isConfigured()) {
      console.info(
        'ℹ️ Supabase credentials not set yet. Provide your Project URL and Anon Key in js/supabase-client.js to connect live backend.'
      );
      return null;
    }
    try {
      const cleanUrl = sanitizeUrl(SUPABASE_CONFIG.url);
      client = window.supabase.createClient(cleanUrl, SUPABASE_CONFIG.anonKey, {
        auth: {
          persistSession: true,
          storage: (typeof window !== 'undefined' && window.sessionStorage) ? window.sessionStorage : undefined,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      });
      console.log('✅ Supabase client initialized successfully on:', cleanUrl);
      return client;
    } catch (err) {
      console.error('❌ Failed to initialize Supabase client:', err);
      return null;
    }
  }

  // Attempt initial initialization
  client = initSupabase();

  // Helper to get client or initialize
  function getClient() {
    if (!client) {
      client = initSupabase();
    }
    return client;
  }

  // ==========================================================================
  // AUTHENTICATION METHODS
  // ==========================================================================

  /**
   * Register a new investor via Supabase Auth
   */
  window.sbSignUp = async function (email, password, { fullName, phone, selectedPlan, referralCode }) {
    const sb = getClient();
    if (!sb) {
      console.warn('Supabase not configured, operating in local mock mode.');
      return { success: false, mock: true, message: 'Supabase credentials required.' };
    }

    try {
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: {
          data: {
            full_name: fullName,
            phone: phone || '',
            selected_plan: selectedPlan || 'Standard Investor',
            referred_by: referralCode || '',
            is_verified: false,
            verification_status: 'pending',
          },
        },
      });

      if (!error && data?.user) {
        // NOTE: In Supabase Auth, when an email is ALREADY registered, signUp returns
        // data.user with identities: [] (empty array) and error: null!
        if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          return { success: false, error: 'An account with this email address already exists. Please log in.' };
        }
        return { success: true, user: data.user, session: data.session };
      }

      // If signUp returned an error (e.g. rate limit on confirmation emails), fallback to serverless provisioning
      throw error || new Error('Auth signup failed');
    } catch (err) {
      console.warn('Standard Supabase Sign Up notice, activating resilient backend provisioning:', err.message);

      const originalMsg = err.message || '';
      if (
        originalMsg.toLowerCase().includes('already') ||
        originalMsg.toLowerCase().includes('registered') ||
        originalMsg.toLowerCase().includes('exists') ||
        originalMsg.includes('email_exists')
      ) {
        return { success: false, error: 'An account with this email address already exists. Please log in.' };
      }

      let lastFallbackError = null;

      try {
        const provRes = await fetch('/api/admin-users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'create',
            email: email,
            password: password,
            full_name: fullName,
            phone: phone,
            selected_plan: selectedPlan
          })
        });

        if (provRes.ok) {
          const provData = await provRes.json();
          // Email verification and authentication remain separate: return user without logging in.
          return {
            success: true,
            user: provData.user || null,
            session: null
          };
        } else {
          const errData = await provRes.json().catch(() => ({}));
          const errMsg = errData.error || '';
          if (
            errMsg.toLowerCase().includes('already') ||
            errMsg.toLowerCase().includes('registered') ||
            errMsg.toLowerCase().includes('exists') ||
            errMsg.includes('email_exists')
          ) {
            return { success: false, error: 'An account with this email address already exists. Please log in.' };
          }
          if (errMsg) lastFallbackError = errMsg;
        }
      } catch (fallbackErr) {
        console.error('Resilient signup fallback error:', fallbackErr);
      }

      const finalError = lastFallbackError || (
        originalMsg.includes('Database error')
          ? 'Registration error: Please verify your credentials or try logging in.'
          : originalMsg
      );
      return { success: false, error: finalError };
    }
  };

  /**
   * Re-send the Supabase confirmation email for an unconfirmed signup.
   * Returns { success, error } so callers can report the real outcome instead of
   * claiming an email was dispatched when nothing was sent.
   */
  window.sbResendConfirmation = async function (email) {
    const sb = getClient();
    if (!sb) return { success: false, error: 'Supabase credentials required.' };
    if (!email) return { success: false, error: 'No email address to send to.' };

    try {
      const { error } = await sb.auth.resend({ type: 'signup', email });
      if (error) throw error;
      return { success: true };
    } catch (err) {
      const msg = err && err.message ? err.message : 'Could not send the confirmation email.';
      console.warn('Supabase resend confirmation notice:', msg);
      return { success: false, error: msg };
    }
  };

  /**
   * Log in existing investor via Supabase Auth
   */
  window.sbSignIn = async function (email, password) {
    const sb = getClient();
    if (!sb) {
      console.warn('Supabase not configured, operating in local mock mode.');
      return { success: false, mock: true, message: 'Supabase credentials required.' };
    }

    try {
      const { data, error } = await sb.auth.signInWithPassword({
        email,
        password,
      });

      if (error) throw error;

      // Fetch profile data
      const profile = await window.sbGetProfile(data.user.id);
      return { success: true, user: data.user, session: data.session, profile };
    } catch (err) {
      console.error('Supabase Sign In Error:', err.message);
      return { success: false, error: err.message };
    }
  };

  // The console's own sign-in (admin-service) already authenticated this
  // browser against Supabase. Reuse that session instead of asking for the
  // password a second time: the token is what the settle endpoint checks.
  window.adoptExistingSupabaseSession = async function (email) {
    if (!isConfigured()) return false;
    try {
      const session = await getValidSession(false);
      if (!session || !session.access_token) return false;
      const sessionEmail = String((session.user && session.user.email) || '').trim().toLowerCase();
      if (email && sessionEmail && sessionEmail !== String(email).trim().toLowerCase()) return false;
      const profile = await window.sbGetProfile(session.user.id);
      if (!profile || profile.is_admin !== true) return false;
      return true;
    } catch (e) {
      return false;
    }
  };

  function clearSupabaseAuthStorage() {
    try {
      if (typeof window === 'undefined') return;
      if (window.sessionStorage) {
        Object.keys(window.sessionStorage).forEach((key) => {
          if (key && (key.startsWith('sb-') || key.includes('supabase.auth'))) {
            window.sessionStorage.removeItem(key);
          }
        });
      }
      if (window.localStorage) {
        Object.keys(window.localStorage).forEach((key) => {
          if (key && (key.startsWith('sb-') || key.includes('supabase.auth'))) {
            window.localStorage.removeItem(key);
          }
        });
      }
    } catch (e) {}
  }

  /**
   * Sign out current user (synchronously clears persisted tokens first so reloads cannot revive the session)
   */
  window.sbSignOut = async function () {
    clearSupabaseAuthStorage();
    const sb = getClient();
    if (!sb) return { success: true };

    try {
      const { error } = await sb.auth.signOut({ scope: 'local' });
      clearSupabaseAuthStorage();
      if (error) throw error;
      return { success: true };
    } catch (err) {
      clearSupabaseAuthStorage();
      console.error('Supabase Sign Out Error:', err.message);
      return { success: false, error: err.message };
    }
  };

  // ==========================================================================
  // PROFILE & DATA METHODS
  // ==========================================================================

  /**
   * Fetch investor profile details
   */
  window.sbGetProfile = async function (userId) {
    const sb = getClient();
    if (!sb) return null;

    try {
      const { data, error } = await sb
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

      if (error) throw error;
      return data;
    } catch (err) {
      console.error('Supabase Profile Fetch Error:', err.message);
      return null;
    }
  };

  /**
   * Update investor profile details (name, phone)
   */
  window.sbUpdateProfile = async function (userId, { fullName, phone }) {
    const sb = getClient();
    if (!sb) return { success: false, mock: true };

    try {
      const payload = {
        updated_at: new Date().toISOString()
      };
      if (fullName !== undefined) payload.full_name = fullName;
      if (phone !== undefined) payload.phone = phone;

      const { data, error } = await sb
        .from('profiles')
        .update(payload)
        .eq('id', userId)
        .select()
        .single();

      if (error) throw error;
      return { success: true, profile: data };
    } catch (err) {
      console.error('Supabase Profile Update Error:', err.message);
      return { success: false, error: err.message };
    }
  };

  /**
   * Resolve a non-expired Supabase access token, refreshing if needed.
   * Returns null when no active session exists or refresh fails.
   */
  async function getValidSession(forceRefresh) {
    const sb = getClient();
    if (!sb || !sb.auth) return null;
    try {
      const { data, error } = await sb.auth.getSession();
      let session = (!error && data && data.session) ? data.session : null;
      if (!session || !session.access_token) return null;

      const expiresAtMs = session.expires_at ? Number(session.expires_at) * 1000 : 0;
      const isExpiring = Boolean(expiresAtMs && expiresAtMs <= Date.now() + 30000);
      if (forceRefresh || isExpiring) {
        if (typeof sb.auth.refreshSession === 'function') {
          const { data: refData, error: refErr } = await sb.auth.refreshSession();
          if (refErr || !refData || !refData.session || !refData.session.access_token) {
            return null;
          }
          session = refData.session;
        } else if (isExpiring) {
          return null;
        }
      }
      return session;
    } catch (e) {
      return null;
    }
  }

  window.getSupabaseAccessToken = async function (forceRefresh) {
    const session = await getValidSession(Boolean(forceRefresh));
    return (session && session.access_token) || null;
  };

  window.hasSupabaseSession = async function () {
    const token = await window.getSupabaseAccessToken(false);
    return Boolean(token);
  };

  /**
   * Get current authenticated user session & profile
   */
  window.sbGetCurrentUser = async function () {
    const sb = getClient();
    if (!sb) return null;

    try {
      const session = await getValidSession(false);
      if (!session || !session.user) {
        return null;
      }
      const profile = await window.sbGetProfile(session.user.id);
      return {
        user: session.user,
        session: session,
        profile: profile
      };
    } catch (err) {
      console.warn('Supabase get session notice:', err.message);
      return null;
    }
  };

  /**
   * Fetch company deposit wallet addresses from database
   */
  window.sbGetSystemWallets = async function () {
    const sb = getClient();
    if (!sb) return null;

    try {
      const { data, error } = await sb
        .from('system_wallets')
        .select('*')
        .eq('is_active', true)
        .neq('symbol', 'PLATFORM_STATE');

      if (error) throw error;
      return data;
    } catch (err) {
      console.error('Supabase System Wallets Fetch Error:', err.message);
      return null;
    }
  };

  /**
   * Submit a deposit transaction request
   */
  window.sbSubmitDeposit = async function ({ userId, amount, currency, txHash, notes }) {
    const sb = getClient();
    if (!sb) return { success: false, mock: true };

    try {
      const { data, error } = await sb.from('transactions').insert([
        {
          user_id: userId,
          type: 'deposit',
          amount: parseFloat(amount),
          currency,
          tx_hash: txHash || '',
          notes: notes || '',
          status: 'pending',
        },
      ]).select();

      if (error) throw error;
      return { success: true, transaction: data[0] };
    } catch (err) {
      console.error('Supabase Submit Deposit Error:', err.message);
      return { success: false, error: err.message };
    }
  };

  /**
   * Submit a withdrawal request
   */
  window.sbSubmitWithdrawal = async function ({ userId, amount, currency, walletAddress }) {
    const sb = getClient();
    if (!sb) return { success: false, mock: true };

    try {
      const { data, error } = await sb.from('transactions').insert([
        {
          user_id: userId,
          type: 'withdrawal',
          amount: parseFloat(amount),
          currency,
          wallet_address: walletAddress,
          status: 'pending',
        },
      ]).select();

      if (error) throw error;
      return { success: true, transaction: data[0] };
    } catch (err) {
      console.error('Supabase Submit Withdrawal Error:', err.message);
      return { success: false, error: err.message };
    }
  };

  /**
   * Fetch user transaction history
   */
  window.sbGetTransactions = async function (userId) {
    const sb = getClient();
    if (!sb) return [];

    try {
      const { data, error } = await sb
        .from('transactions')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (error) throw error;
      return data || [];
    } catch (err) {
      console.error('Supabase Transactions Fetch Error:', err.message);
      return [];
    }
  };

  // ==========================================================================
  // AUTHENTICATED SERVER API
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

  /**
   * fetch() wrapper for our own /api/* endpoints. Adds the signed-in user's
   * Supabase access token so the server can check who is calling.
   * Privileged keys never live in the browser.
   */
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

    if (token) headers.Authorization = `Bearer ${token}`;
    options.headers = headers;
    if (options.body !== undefined && typeof options.body !== 'string') {
      options.body = JSON.stringify(options.body);
    }

    let res = await fetch(path, options);
    if (res.status === 401 && token && !options._retried) {
      const freshToken = await window.getSupabaseAccessToken(true);
      if (freshToken && freshToken !== token) {
        const retryOptions = Object.assign({}, options, {
          _retried: true,
          headers: Object.assign({}, headers, { Authorization: `Bearer ${freshToken}` })
        });
        res = await fetch(path, retryOptions);
      }
    }
    return res;
  };

  /**
   * Shared platform state (deposits, withdrawals, investments, ledger).
   * The server is the source of truth; every write is one record at a time.
   */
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

  /**
   * Collision-resistant record id, e.g. DEP-7F3K9QX2M4. Records from every
   * investor share one list on the server, so 4 random digits are not enough.
   */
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
    bytes.forEach(b => { out += alphabet[b % alphabet.length]; });
    return `${prefix}-${out}`;
  };

  /**
   * Admin logins that pass the console's own password check still need a
   * Supabase session: the server only accepts live changes from a signed-in
   * account with is_admin. Signs in with the same email and password and
   * reports whether live changes will work.
   */
  window.ensureAdminSupabaseSession = async function (email, password) {
    if (!isConfigured() || !window.sbSignIn) return false;
    try {
      const current = window.sbGetCurrentUser ? await window.sbGetCurrentUser() : null;
      if (current && current.user && current.profile && current.profile.is_admin === true) {
        if (!email || String(current.user.email || '').toLowerCase() === String(email).trim().toLowerCase()) {
          return true;
        }
      }
      // No password supplied: adopt the session the console already signed in
      // with, if it is a live admin session for this account.
      if (!password) {
        if (window.adoptExistingSupabaseSession && await window.adoptExistingSupabaseSession(email)) return true;
        return false;
      }
      const res = await window.sbSignIn(email, password);
      if (res && res.success && res.profile && res.profile.is_admin === true) return true;
      if (res && res.success && (!res.profile || res.profile.is_admin !== true)) {
        if (window.sbSignOut) await window.sbSignOut().catch(() => {});
      }
    } catch (e) {}
    if (window.showToast) {
      window.showToast('Console opened, but live database changes need your Supabase admin account (same email and password).', 'warning');
    }
    return false;
  };

  // Cross-tab realtime message bus (uses BroadcastChannel + CustomEvent, zero localStorage)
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

  // Expose check helper globally
  window.isSupabaseConfigured = isConfigured;
  window.getSupabaseClient = getClient;
})();
