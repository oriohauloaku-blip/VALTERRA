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
