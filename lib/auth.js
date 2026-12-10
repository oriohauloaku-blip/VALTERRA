// Session and password authentication for the Valterra platform.
//
// Passwords are hashed with bcrypt. A login creates a random opaque session
// token; only its SHA-256 hash is stored in `sessions`. The raw token is sent
// to the browser as an httpOnly cookie and also returned to the client so the
// existing fetch wrapper can send it as `Authorization: Bearer <token>`.

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { HttpError } from './http.js';
import { getNeonSessionUser } from './neon-auth.js';

export const SESSION_COOKIE = 'valterra_session';
export const SESSION_TTL_DAYS = Number(process.env.SESSION_TTL_DAYS || 7);
const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS || 10);

export function hashPassword(password) {
  return bcrypt.hash(String(password), BCRYPT_ROUNDS);
}

export function verifyPassword(password, hash) {
  if (!hash) return Promise.resolve(false);
  return bcrypt.compare(String(password), String(hash));
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function sessionExpiry() {
  return new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);
}

/** Create a session row and return the raw token (never stored in plaintext). */
export async function createSession(db, userId, { userAgent = '', ip = '' } = {}) {
  const token = randomToken(32);
  const tokenHash = sha256(token);
  const expiresAt = sessionExpiry();
  await db.query(
    `insert into sessions (user_id, token_hash, expires_at, user_agent, ip)
     values ($1, $2, $3, $4, $5)`,
    [userId, tokenHash, expiresAt, String(userAgent || '').slice(0, 500), String(ip || '').slice(0, 100)]
  );
  return { token, expiresAt };
}

/** Resolve a raw session token to the signed-in user, or null. */
export async function getSessionUser(db, token) {
  if (!token) return null;
  const tokenHash = sha256(token);
  const res = await db.query(
    `select u.id, u.email, u.full_name, u.is_admin, u.is_verified, u.verification_status,
            u.status, s.expires_at
       from sessions s
       join users u on u.id = s.user_id
      where s.token_hash = $1 and s.expires_at > now()
      limit 1`,
    [tokenHash]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    email: String(row.email || '').trim().toLowerCase(),
    isAdmin: row.is_admin === true,
    isVerified: row.is_verified === true,
    verificationStatus: row.verification_status,
    status: row.status
  };
}

export async function deleteSession(db, token) {
  if (!token) return;
  await db.query('delete from sessions where token_hash = $1', [sha256(token)]);
}

export async function deleteAllSessions(db, userId) {
  await db.query('delete from sessions where user_id = $1', [userId]);
}

/** Extract a bearer token from an Authorization header. */
export function bearerToken(authorizationHeader) {
  const match = /^Bearer\s+(.+)$/i.exec(String(authorizationHeader || '').trim());
  return match ? match[1].trim() : '';
}

/** Read the session token from a Next.js request (header first, then cookie). */
export function tokenFromRequest(request) {
  const header = bearerToken(request.headers.get('authorization'));
  if (header) return header;
  const cookie = request.cookies.get(SESSION_COOKIE);
  return cookie ? cookie.value : '';
}

/** Link a Neon Auth identity (email, name) to the app user row, creating
 * a minimal row on first sign-in. Returns the caller shape used everywhere. */
export async function resolveCallerByEmail(db, neonUser) {
  const email = String(neonUser?.email || '').trim().toLowerCase();
  if (!email || !db) return null;
  const res = await db.query('select * from users where lower(email) = $1 limit 1', [email]);
  let row = res.rows[0];
  if (!row) {
    // Neon Auth only marks emailVerified=true after the user confirms the
    // Neon-sent link; until then keep the app row pending so the
    // verification gate (legacy login + UI) still applies.
    const neonVerified = neonUser.emailVerified === true;
    const created = await db.query(
      `insert into users (email, full_name, is_verified, verification_status, status)
       values ($1, $2, $3, $4, $5) returning *`,
      [
        email,
        String(neonUser.name || '').trim() || null,
        neonVerified,
        neonVerified ? 'verified' : 'pending',
        neonVerified ? 'active' : 'pending'
      ]
    );
    row = created.rows[0];
  } else if (row.is_verified !== true && neonUser.emailVerified === true) {
    const status = ['pending', 'pending review', ''].includes(String(row.status || '').toLowerCase())
      ? 'active'
      : row.status;
    const promoted = await db.query(
      `update users set is_verified = true, verification_status = 'verified', status = $2, updated_at = now()
       where id = $1 returning *`,
      [row.id, status]
    );
    row = promoted.rows[0] || row;
  }
  if (!row || row.status === 'suspended') return null;
  return {
    id: row.id,
    email: String(row.email || '').trim().toLowerCase(),
    isAdmin: row.is_admin === true,
    isVerified: row.is_verified === true,
    verificationStatus: row.verification_status,
    status: row.status
  };
}

/** Resolve the caller for a Next.js request: Neon Auth session first
 * (linked by email), legacy opaque session as fallback. */
export async function getCallerFromRequest(request, db) {
  const neonUser = await getNeonSessionUser(request).catch(() => null);
  if (neonUser?.email) {
    const linked = await resolveCallerByEmail(db, neonUser).catch(() => null);
    if (linked) return linked;
  }
  const token = tokenFromRequest(request);
  if (!token) return null;
  return getSessionUser(db, token);
}

export function setSessionCookie(response, token, expiresAt) {
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: expiresAt
  });
  return response;
}

export function clearSessionCookie(response) {
  response.cookies.set(SESSION_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0
  });
  return response;
}

export function requireVerified(caller) {
  if (!caller) throw new HttpError(401, 'Authentication required');
  if (!caller.isVerified) throw new HttpError(403, 'Email verification required');
  return caller;
}

/** Authorization header value for a request, falling back to the session cookie. */
export function bearerFromRequest(request) {
  const header = request.headers.get('authorization');
  if (header) return header;
  const cookie = request.cookies.get(SESSION_COOKIE);
  return cookie ? `Bearer ${cookie.value}` : '';
}
