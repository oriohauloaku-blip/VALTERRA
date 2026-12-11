// Neon Auth (Managed Better Auth) server instance.
//
// Enabled by `neon deploy` (auth: true in neon.ts), which writes
// NEON_AUTH_BASE_URL into .env. Caller resolution: Neon Auth session first
// (linked to the app `users` row by email), legacy lib/auth.js session as
// fallback so existing logins keep working during cutover.
// Loaded lazily: @neon/auth/next/server imports next/headers, which plain
// Node (tests, scripts) cannot resolve. Next.js routes load it normally.
let createNeonAuthPromise = null;

export const neonAuthConfigured = Boolean(
  process.env.NEON_AUTH_BASE_URL && process.env.NEON_AUTH_COOKIE_SECRET
);

let cached = null;

async function loadCreateNeonAuth() {
  if (!createNeonAuthPromise) {
    createNeonAuthPromise = import('@neon/auth/next/server').then((m) => m.createNeonAuth);
  }
  return createNeonAuthPromise;
}

export async function getNeonAuth() {
  if (!neonAuthConfigured) return null;
  if (!cached) {
    const createNeonAuth = await loadCreateNeonAuth();
    cached = createNeonAuth({
      baseUrl: process.env.NEON_AUTH_BASE_URL,
      cookies: { secret: process.env.NEON_AUTH_COOKIE_SECRET }
    });
  }
  return cached;
}

/**
 * Neon Auth session user for this request, or null. Never throws.
 *
 * `auth.getSession()` in route handlers reads cookies via next/headers()
 * (request-store), which only exists inside the catch-all auth route — so
 * validate by calling the Neon Auth get-session endpoint directly with this
 * request's cookies (exactly what the SDK proxy forwards).
 */
export async function getNeonSessionUser(request) {
  if (!neonAuthConfigured || !request) return null;
  try {
    const headers = typeof request.headers?.get === 'function'
      ? request.headers
      : new Headers(request.headers || {});
    const cookie = headers.get('cookie') || '';
    if (!cookie.includes('neon-auth')) return null;
    const res = await fetch(
      `${String(process.env.NEON_AUTH_BASE_URL).replace(/\/+$/, '')}/get-session`,
      { headers: { cookie }, cache: 'no-store' }
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data?.user?.email) return null;
    return data.user;
  } catch {
    return null;
  }
}

/**
 * Create the identity in Neon Auth (Managed Better Auth) so the account exists
 * in neon_auth.user as well as the app `users` table.
 *
 * Returns { ok: true, user } on success, { ok: false, status, code, message }
 * on a rejected sign-up, or { ok: false, unavailable: true } when Neon Auth is
 * not configured / unreachable (caller falls back to a local-only account).
 */
function neonSignUpOrigin(origin) {
  // Neon Auth rejects any Origin that is not in its trusted-domains list with
  // INVALID_ORIGIN, which would otherwise abort the whole registration.
  // Local/dev origins are not trusted there, so fall back to the configured
  // app origin when the request origin is missing or points at localhost.
  const configured = String(process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');
  if (origin) {
    try {
      const { hostname } = new URL(origin);
      const isLocal = hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.local');
      if (!isLocal) return String(origin).replace(/\/+$/, '');
    } catch (e) {
      return String(origin).replace(/\/+$/, '');
    }
  }
  return configured || undefined;
}

export async function neonSignUp({ email, password, name, origin }) {
  if (!neonAuthConfigured) return { ok: false, unavailable: true };
  const base = String(process.env.NEON_AUTH_BASE_URL).replace(/\/+$/, '');
  const headers = { 'content-type': 'application/json' };
  const signupOrigin = neonSignUpOrigin(origin);
  if (signupOrigin) headers.origin = signupOrigin;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${base}/sign-up/email`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, password, name: name || undefined }),
        cache: 'no-store'
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.user) return { ok: true, user: data.user };
      const code = data?.code || '';
      const transient = res.status >= 500 || code === 'NETWORK_DNS';
      if (!transient) {
        return { ok: false, status: res.status, code, message: data?.message || data?.error || 'Neon Auth rejected the sign-up' };
      }
      lastErr = { status: res.status, code, message: data?.message || 'Neon Auth unavailable' };
    } catch (err) {
      lastErr = { status: 0, code: 'NETWORK', message: err.message };
    }
  }
  return { ok: false, unavailable: true, ...lastErr };
}
