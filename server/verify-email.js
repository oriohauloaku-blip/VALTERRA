// Shared email validation and live Supabase verification confirmation handler
// for /api/verify-email (Vercel and Cloudflare Pages).
//
// Strictly handles syntax/MX validation, initial pending-verification marking on
// registration, and link-based email confirmation WITHOUT generating any login
// session, access token, or refresh token.

import {
  getServerConfig,
  getCaller,
  mutatePlatformState,
  applyOperation,
  formatPendingQueueRow,
  upsertPendingQueueRows,
  HttpError
} from './core.js';

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'mailinator.net', 'mailin8r.com', 'suremail.info', 'spamherelots.com',
  'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'tempmail.net', 'tempmailaddress.com', 'tempmail.plus',
  '10minutemail.com', '10minutemail.net', '10minutemail.org', '10minmail.com',
  'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamail.biz', 'guerrillamailblock.com',
  'grr.la', 'sharklasers.com', 'pokemail.net', 'spam4.me',
  'yopmail.com', 'yopmail.fr', 'yopmail.net', 'cool.fr.nf', 'jetable.fr.nf', 'nospam.ze.tc', 'nomail.xl.cx',
  'trashmail.com', 'trashmail.net', 'trashmail.me', 'trashmail.org', 'trashmail.ws',
  'dispostable.com', 'maildrop.cc', 'inboxkitten.com', 'throwawaymail.com', 'burnermail.io',
  'getairmail.com', 'fakemailgenerator.com', 'emailondeck.com', 'nada.ltd', 'getnada.com', 'dropmail.me',
  'mohmal.com', 'crazymailing.com', 'mytemp.email', 'generator.email', 'tempail.com',
  'armyspy.com', 'cuvox.de', 'dayrep.com', 'fleckens.hu', 'gustr.com', 'jourrapide.com', 'rhyta.com',
  'superrito.com', 'teleworm.us', 'einrot.com', 'trbvm.com', 'chacuo.net', '0-mail.com', 'zillamail.com',
  'fakeinbox.com', 'disposablemail.com', 'tempinbox.com', 'trashymail.com', 'mytempemail.com', 'spamfree24.org',
  'spambox.us', 'mailcatch.com', 'mailnull.com', 'mintemail.com', 'test.com', 'example.com', 'example.org',
  'example.net', 'fake.com', 'fakeemail.com', 'temp.com', 'spam.com', 'sample.com', 'dummy.com', 'invalid.com',
  'nowhere.com', 'asdf.com', 'qwerty.com', 'xyz.com', 'testing.com'
]);

const BLOCKED_USERNAMES = new Set([
  'test', 'testing', 'fake', 'dummy', 'sample', 'asdf', 'asdfgh', 'qwerty', '123', '1234', '12345',
  'admin', 'administrator', 'root', 'noreply', 'no-reply', 'temp', 'spam', 'random', 'null', 'void'
]);

const RECENT_SIGNUP_WINDOW_MS = 5 * 60 * 1000;

function serviceHeaders(cfg, extra = {}) {
  return Object.assign(
    {
      apikey: cfg.serviceKey,
      Authorization: `Bearer ${cfg.serviceKey}`,
      'Content-Type': 'application/json'
    },
    extra
  );
}

async function findProfile(cfg, { id, email }, fetchImpl) {
  if (id && String(id).length > 20) {
    const res = await fetchImpl(
      `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}&select=id,email,is_admin,status,is_verified,verification_status,created_at`,
      { headers: serviceHeaders(cfg) }
    );
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      if (Array.isArray(rows) && rows[0]) return rows[0];
    }
  }
  if (email) {
    const clean = String(email).trim().toLowerCase();
    const res = await fetchImpl(
      `${cfg.url}/rest/v1/profiles?email=ilike.${encodeURIComponent(clean)}&select=id,email,is_admin,status,is_verified,verification_status,created_at`,
      { headers: serviceHeaders(cfg) }
    );
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      if (Array.isArray(rows) && rows[0]) return rows[0];
    }
  }
  return null;
}

async function patchProfileVerification(cfg, userId, { isVerified, verificationStatus, status }, fetchImpl) {
  const fullPatch = {
    is_verified: Boolean(isVerified),
    verification_status: verificationStatus,
    updated_at: new Date().toISOString()
  };
  if (status) fullPatch.status = status;

  const res = await fetchImpl(
    `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: serviceHeaders(cfg),
      body: JSON.stringify(fullPatch)
    }
  );
  if (res.ok) return true;

  // Schema fallback if older database lacks is_verified / verification_status columns
  const minPatch = { updated_at: fullPatch.updated_at };
  if (status) minPatch.status = status;
  const fallbackRes = await fetchImpl(
    `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
    {
      method: 'PATCH',
      headers: serviceHeaders(cfg),
      body: JSON.stringify(minPatch)
    }
  );
  return fallbackRes.ok;
}

async function updateVerificationState({ cfg, profile, isVerified, verificationStatus, emailLinkVerified, emailConfirmBypassed, clearManualOverride, status, pendingPlan, fetchImpl }) {
  const cleanEmail = String(profile.email || '').trim().toLowerCase();
  const userId = profile.id;

  await patchProfileVerification(cfg, userId, { isVerified, verificationStatus, status }, fetchImpl);

  try {
    const metadata = {
      is_verified: Boolean(isVerified),
      verification_status: verificationStatus,
      email_link_verified: Boolean(emailLinkVerified)
    };
    if (emailConfirmBypassed !== undefined) {
      metadata.email_confirm_bypassed = Boolean(emailConfirmBypassed);
    }
    if (clearManualOverride) {
      metadata.manual_verification_override = null;
    }
    const authPayload = { user_metadata: metadata };
    // Only mark email_confirm on verification confirmation, never during init_pending,
    // so Supabase's signup verification link token remains valid until clicked.
    if (isVerified) {
      authPayload.email_confirm = true;
    }
    await fetchImpl(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      headers: serviceHeaders(cfg),
      body: JSON.stringify(authPayload)
    });
  } catch (e) {}

  let savedDep = null;
  await mutatePlatformState(
    cfg,
    (current) => {
      if (!current.userVerifications || typeof current.userVerifications !== 'object') {
        current.userVerifications = {};
      }
      if (userId) {
        current.userVerifications[userId] = Boolean(isVerified);
        current.userVerifications[String(userId).toLowerCase()] = Boolean(isVerified);
      }
      if (cleanEmail) {
        current.userVerifications[cleanEmail] = Boolean(isVerified);
      }

      if (pendingPlan && typeof pendingPlan === 'object') {
        const caller = { id: userId, email: cleanEmail, isAdmin: false };
        if (pendingPlan.initialInvestment && typeof pendingPlan.initialInvestment === 'object') {
          const inv = Object.assign({}, pendingPlan.initialInvestment, {
            status: 'Pending Approval',
            startTimestamp: null,
            accruedProfit: 0,
            totalEarned: 0
          });
          applyOperation(current, { op: 'setInvestments', investments: [inv] }, caller);
        }
        if (pendingPlan.initialTransaction && typeof pendingPlan.initialTransaction === 'object') {
          applyOperation(current, { op: 'addTransaction', transaction: pendingPlan.initialTransaction }, caller);
        }
        if (pendingPlan.pendingDeposit && typeof pendingPlan.pendingDeposit === 'object' && pendingPlan.pendingDeposit.id) {
          savedDep = applyOperation(current, { op: 'upsertDeposit', record: pendingPlan.pendingDeposit }, caller);
        }
      }
    },
    fetchImpl
  );

  if (savedDep && savedDep.id) {
    await upsertPendingQueueRows(cfg, [formatPendingQueueRow('deposit', savedDep)], fetchImpl);
  }
}

export async function validateEmailMx({ email, fetchImpl = fetch }) {
  const rawEmail = String(email || '').trim().toLowerCase();
  if (!rawEmail) {
    return { status: 400, body: { valid: false, reason: 'Email address is required.' } };
  }

  const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
  if (!emailRegex.test(rawEmail) || rawEmail.length > 254 || rawEmail.includes('..')) {
    return { status: 200, body: { valid: false, reason: 'Please enter a valid institutional email address.' } };
  }

  const [username, domain] = rawEmail.split('@');

  if (BLOCKED_USERNAMES.has(username) || /^([a-z0-9])\1{3,}$/.test(username)) {
    return {
      status: 200,
      body: {
        valid: false,
        reason: 'Placeholder or test email addresses are not permitted. Please use your real email.'
      }
    };
  }

  if (DISPOSABLE_DOMAINS.has(domain)) {
    return {
      status: 200,
      body: {
        valid: false,
        reason: `Temporary or disposable email domains (@${domain}) are strictly blocked. Please use a verified personal or corporate email.`
      }
    };
  }

  try {
    const dohUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`;
    const dohRes = await fetchImpl(dohUrl, { headers: { accept: 'application/dns-json' } });
    if (dohRes.ok) {
      const dohData = await dohRes.json();
      const hasMx = dohData.Status === 0 && Array.isArray(dohData.Answer) && dohData.Answer.length > 0;
      if (!hasMx) {
        return {
          status: 200,
          body: {
            valid: false,
            reason: `The domain @${domain} has no active mail exchange (MX) servers and cannot receive email.`
          }
        };
      }
    }
  } catch (err) {
    console.warn('DNS MX check notice:', err && err.message);
  }

  return { status: 200, body: { valid: true, email: rawEmail, domain } };
}

export async function handleVerifyEmail({ method, authorization, body, query, env = {}, fetchImpl = fetch }) {
  const data = body && typeof body === 'object' ? body : {};
  const action = String(data.action || '').trim().toLowerCase();

  if (action === 'init_pending' || action === 'confirm') {
    try {
      const cfg = getServerConfig(env);
      const email = String(data.email || '').trim().toLowerCase();
      const id = data.id ? String(data.id).trim() : '';
      if (!email && !id) {
        return { status: 400, body: { success: false, error: 'Email or user ID is required.' } };
      }

      const profile = await findProfile(cfg, { id, email }, fetchImpl);
      if (!profile) {
        return { status: 404, body: { success: false, error: 'Account profile not found.' } };
      }
      if (profile.is_admin === true) {
        return { status: 403, body: { success: false, error: 'Administrator accounts cannot be modified through email verification.' } };
      }

      if (action === 'init_pending') {
        const caller = authorization ? await getCaller(cfg, authorization, fetchImpl).catch(() => null) : null;
        const createdMs = Date.parse(profile.created_at || '');
        const isFreshSignup = !Number.isNaN(createdMs) && (Date.now() - createdMs) <= RECENT_SIGNUP_WINDOW_MS;
        const isOwnCaller = Boolean(caller && caller.id === profile.id);
        if (!isFreshSignup && !isOwnCaller) {
          return { status: 403, body: { success: false, error: 'Verification pending state can only be initialized for a new registration.' } };
        }

        // Check auth metadata so already link-confirmed accounts are never reverted
        const authRes = await fetchImpl(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(profile.id)}`, {
          headers: serviceHeaders(cfg)
        });
        const authUser = authRes.ok ? await authRes.json().catch(() => null) : null;
        if (authUser && authUser.user_metadata && authUser.user_metadata.email_link_verified === true) {
          return { status: 200, body: { success: true, verified: true } };
        }

        const alreadyConfirmedAtSignup = Boolean(authUser && (authUser.email_confirmed_at || authUser.confirmed_at));

        const pendingPlan = (data.pendingDeposit || data.initialInvestment || data.initialTransaction)
          ? {
              pendingDeposit: data.pendingDeposit,
              initialInvestment: data.initialInvestment,
              initialTransaction: data.initialTransaction
            }
          : null;

        await updateVerificationState({
          cfg,
          profile,
          isVerified: false,
          verificationStatus: 'pending',
          emailLinkVerified: false,
          emailConfirmBypassed: alreadyConfirmedAtSignup ? true : undefined,
          status: 'pending',
          pendingPlan,
          fetchImpl
        });
        return { status: 200, body: { success: true, verified: false } };
      }

      // action === 'confirm': marks email ownership confirmed WITHOUT creating any login session
      await updateVerificationState({
        cfg,
        profile,
        isVerified: true,
        verificationStatus: 'verified',
        emailLinkVerified: true,
        emailConfirmBypassed: false,
        clearManualOverride: true,
        status: ['pending', 'pending review'].includes(String(profile.status || '').trim().toLowerCase()) ? 'active' : undefined,
        fetchImpl
      });
      return {
        status: 200,
        body: {
          success: true,
          verified: true,
          email: profile.email || email
        }
      };
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return { status, body: { success: false, error: err.message || 'Verification error' } };
    }
  }

  const targetEmail = (data.email || (query && query.email) || '').trim().toLowerCase();
  return validateEmailMx({ email: targetEmail, fetchImpl });
}
