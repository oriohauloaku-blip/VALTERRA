import { createNeonAuth } from '@neon/auth/next/server';

export const dynamic = 'force-dynamic';

// Neon Auth proxy: forwards /api/auth/* (sign-in, sign-up, session, ...)
// to the Managed Auth instance on this branch. Requires NEON_AUTH_BASE_URL
// + NEON_AUTH_COOKIE_SECRET in .env (written by `neon deploy`).
const notConfigured = async () =>
  Response.json(
    { error: 'Neon Auth is not configured yet. Run `neon deploy` to enable it.' },
    { status: 503 }
  );

const handlers =
  process.env.NEON_AUTH_BASE_URL && process.env.NEON_AUTH_COOKIE_SECRET
    ? createNeonAuth({
        baseUrl: process.env.NEON_AUTH_BASE_URL,
        cookies: { secret: process.env.NEON_AUTH_COOKIE_SECRET }
      }).handler()
    : { GET: notConfigured, POST: notConfigured, PUT: notConfigured, DELETE: notConfigured, PATCH: notConfigured };

export const { GET, POST, PUT, DELETE, PATCH } = handlers;
