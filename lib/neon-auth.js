// Neon Auth (Managed Better Auth) server instance.
//
// Enabled by `neon deploy` (auth: true in neon.ts), which writes
// NEON_AUTH_BASE_URL into .env. Until that happens the legacy email+password
// sessions in lib/auth.js keep serving the app; cutover swaps getCaller
// resolution to auth.getSession() (see lib/auth.js TODO).
import { createNeonAuth } from '@neon/auth/next/server';

export const neonAuthConfigured = Boolean(
  process.env.NEON_AUTH_BASE_URL && process.env.NEON_AUTH_COOKIE_SECRET
);

let cached = null;

export function getNeonAuth() {
  if (!neonAuthConfigured) return null;
  if (!cached) {
    cached = createNeonAuth({
      baseUrl: process.env.NEON_AUTH_BASE_URL,
      cookies: { secret: process.env.NEON_AUTH_COOKIE_SECRET }
    });
  }
  return cached;
}
