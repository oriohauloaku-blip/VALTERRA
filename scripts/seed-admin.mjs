// Create or promote an administrator account.
//
//   ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='...' npm run db:seed-admin
//
// The password is hashed with bcrypt before it is stored.

import bcrypt from 'bcryptjs';
import pg from 'pg';

const { Pool } = pg;

const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const password = String(process.env.ADMIN_PASSWORD || '');
const fullName = String(process.env.ADMIN_NAME || 'Administrator');

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
if (!email || !password) {
  console.error('ADMIN_EMAIL and ADMIN_PASSWORD are required.');
  process.exit(1);
}
if (password.length < 8) {
  console.error('ADMIN_PASSWORD must be at least 8 characters.');
  process.exit(1);
}

const sslDisabled = String(process.env.PGSSL || '').toLowerCase() === 'disable';
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: sslDisabled ? false : { rejectUnauthorized: false }
});

try {
  const passwordHash = await bcrypt.hash(password, 10);
  const res = await pool.query(
    `insert into users (email, password_hash, full_name, is_admin, is_verified, verification_status, status)
     values ($1, $2, $3, true, true, 'verified', 'active')
     on conflict (lower(email)) do update set
       password_hash = excluded.password_hash,
       full_name = coalesce(users.full_name, excluded.full_name),
       is_admin = true,
       is_verified = true,
       verification_status = 'verified',
       status = 'active',
       updated_at = now()
     returning id, email, is_admin`,
    [email, passwordHash, fullName]
  );
  console.log('✅ Administrator ready:', res.rows[0]);
} catch (err) {
  console.error('❌ Could not seed administrator:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
