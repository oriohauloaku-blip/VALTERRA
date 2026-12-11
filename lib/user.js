// Shared user helpers for the auth routes.

import { randomToken, sha256 } from './auth.js';

/** The user shape returned to the browser (never includes password_hash). */
export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    phone: row.phone,
    country: row.country,
    balance: Number(row.balance) || 0,
    liquid_usd: Number(row.liquid_usd) || 0,
    gold_balance_grams: Number(row.gold_balance_grams) || 0,
    profit_val: Number(row.profit_val) || 0,
    total_deposit: Number(row.total_deposit) || 0,
    total_withdrawn: Number(row.total_withdrawn) || 0,
    tier: row.tier,
    selected_plan: row.selected_plan,
    referral_code: row.referral_code,
    referred_by: row.referred_by,
    is_admin: row.is_admin === true,
    is_verified: row.is_verified === true,
    verification_status: row.verification_status,
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

export function randomReferralCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

/** Create a single-use token row and return the raw token. */
export async function createToken(db, table, userId, ttlMs) {
  const token = randomToken(32);
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + ttlMs);
  await db.query(
    `insert into ${table} (user_id, token_hash, expires_at) values ($1, $2, $3)`,
    [userId, tokenHash, expiresAt]
  );
  return { token, expiresAt };
}

/** Invalidate a token row (e.g. after the email carrying it failed to send). */
export async function invalidateToken(db, table, token) {
  if (!token) return;
  const tokenHash = sha256(token);
  await db.query(`update ${table} set used_at = now() where token_hash = $1 and used_at is null`, [tokenHash]);
}

/** Consume a token row, returning the user_id or null. */
export async function consumeToken(db, table, token) {
  if (!token) return null;
  const tokenHash = sha256(token);
  const res = await db.query(
    `update ${table}
        set used_at = now()
      where token_hash = $1 and used_at is null and expires_at > now()
      returning user_id`,
    [tokenHash]
  );
  return res.rows[0] ? res.rows[0].user_id : null;
}
