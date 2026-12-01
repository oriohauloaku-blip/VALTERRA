// Shared reCAPTCHA v3 verification for /api/verify-recaptcha (Vercel and Cloudflare).
//
// Only a real low score from Google counts as a bot. Anything that means the check
// could not run (no secret on the host, secret that does not match the site key,
// expired token, Google unreachable) is reported as "unverified", never as a bot,
// so a configuration problem cannot lock every real visitor out of sign-up/login.

export const BOT_SCORE_THRESHOLD = 0.3;

// Google error codes that mean our configuration is wrong, not that the visitor is a bot.
const CONFIG_ERRORS = new Set(['missing-input-secret', 'invalid-input-secret', 'bad-request']);

export function classifyRecaptcha(googleData) {
  const data = googleData || {};
  const errors = Array.isArray(data['error-codes']) ? data['error-codes'] : [];

  if (data.success === true) {
    const score = typeof data.score === 'number' ? data.score : null;
    if (score !== null && score < BOT_SCORE_THRESHOLD) {
      return { status: 403, isBot: true, verified: true, reason: 'low-score' };
    }
    return { status: 200, isBot: false, verified: true, reason: 'ok' };
  }

  const reason = errors.some((e) => CONFIG_ERRORS.has(e))
    ? 'server-misconfigured'
    : 'token-rejected'; // usually site key / secret mismatch, domain not allowed, or expired token
  return { status: 200, isBot: false, verified: false, reason };
}

export async function handleVerifyRecaptcha({ token, remoteip, env = {}, fetchImpl = fetch }) {
  if (!token) {
    return { status: 400, body: { success: false, isBot: false, verified: false, reason: 'missing-token' } };
  }

  const secret = env.RECAPTCHA_SECRET_KEY;
  if (!secret) {
    console.error('[verify-recaptcha] RECAPTCHA_SECRET_KEY is not set; skipping bot check.');
    return { status: 200, body: { success: false, isBot: false, verified: false, reason: 'server-misconfigured' } };
  }

  let googleData;
  try {
    const params = new URLSearchParams({ secret, response: token });
    if (remoteip) params.append('remoteip', String(remoteip).split(',')[0].trim());
    const res = await fetchImpl('https://www.google.com/recaptcha/api/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    });
    googleData = await res.json();
  } catch (err) {
    console.error('[verify-recaptcha] could not reach Google:', err && err.message);
    return { status: 200, body: { success: false, isBot: false, verified: false, reason: 'google-unreachable' } };
  }

  const verdict = classifyRecaptcha(googleData);
  if (!verdict.verified) {
    console.error('[verify-recaptcha] token not verified:', verdict.reason, googleData['error-codes'] || []);
  }
  return {
    status: verdict.status,
    body: {
      success: googleData.success === true,
      score: googleData.score,
      action: googleData.action,
      hostname: googleData.hostname,
      'error-codes': googleData['error-codes'],
      isBot: verdict.isBot,
      verified: verdict.verified,
      reason: verdict.reason
    }
  };
}
