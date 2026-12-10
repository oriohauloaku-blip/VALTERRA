#!/usr/bin/env node
/**
 * Verifies the server-side configuration the platform needs at runtime.
 *
 *   npm run check:env
 *
 * Checks, in order:
 *   1. DATABASE_URL is present and reachable (a real `select 1`).
 *   2. The schema has been migrated (users / platform_state exist).
 *   4. SMTP is either configured or explicitly absent (links then log to console).
 *
 * Exits non-zero on the first hard failure so a broken deploy fails loudly
 * instead of surfacing mid-settlement.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function readEnvFile(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const fileEnv = readEnvFile(join(root, '.env'));
const env = { ...fileEnv, ...process.env };

const fail = (msg, hint) => {
  console.error(`\n ✗ ${msg}`);
  if (hint) console.error(`   ${hint}`);
  console.error('');
  process.exit(1);
};

const warn = (msg, hint) => {
  console.warn(`\n ! ${msg}`);
  if (hint) console.warn(`   ${hint}`);
};

// ---------------------------------------------------------------- database
const databaseUrl = String(env.DATABASE_URL || '').trim();
if (!databaseUrl) {
  fail(
    'DATABASE_URL is missing — nothing can be read or written.',
    'Set DATABASE_URL in .env (Neon: use the pooled "-pooler" connection string).'
  );
}
if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) {
  fail('DATABASE_URL is not a postgres:// connection string.', 'Expected postgresql://user:pass@host/db?sslmode=require');
}

let pg;
try {
  pg = await import('pg');
} catch (e) {
  fail('The "pg" package is not installed.', 'Run `npm install`.');
}

const ssl = String(env.PGSSL || '').toLowerCase() === 'disable' ? false : { rejectUnauthorized: false };
const client = new pg.default.Client({ connectionString: databaseUrl, ssl });

try {
  await client.connect();
} catch (e) {
  fail(`Could not connect to PostgreSQL: ${e.message}`, 'Check the host, credentials and that the database is awake.');
}

try {
  await client.query('select 1');
  console.log(' ✓ DATABASE_URL connects');

  const { rows } = await client.query(
    `select table_name from information_schema.tables
      where table_schema = 'public'
        and table_name in ('users','sessions','platform_state','system_wallets')`
  );
  const found = new Set(rows.map((r) => r.table_name));
  const missing = ['users', 'sessions', 'platform_state', 'system_wallets'].filter((t) => !found.has(t));
  if (missing.length) {
    fail(
      `Schema is not migrated (missing: ${missing.join(', ')}).`,
      'Run `npm run db:migrate` against this DATABASE_URL.'
    );
  }
  console.log(' ✓ Schema is migrated');

  const admins = await client.query('select count(*)::int as n from users where is_admin = true');
  if (admins.rows[0].n === 0) {
    warn(
      'No administrator account exists yet.',
      'Run `ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run db:seed-admin`.'
    );
  } else {
    console.log(` ✓ ${admins.rows[0].n} administrator account(s)`);
  }
} finally {
  await client.end().catch(() => {});
}

const appUrl = String(env.APP_URL || '').trim().replace(/\/+$/, '');
if (!appUrl) {
  warn('APP_URL is not set.', 'Verification and reset links will fall back to http://localhost:3000.');
}

// ---------------------------------------------------------------- neon auth
if (!String(env.NEON_AUTH_BASE_URL || '').trim()) {
warn(
'NEON_AUTH_BASE_URL is not set — Neon Auth sessions cannot be validated.',
'Run `neon deploy` (auth: true in neon.ts) to enable Neon Auth.'
);
} else {
console.log(' ✓ Neon Auth configured');
}
if (!String(env.NEON_AUTH_COOKIE_SECRET || '').trim()) {
warn(
'NEON_AUTH_COOKIE_SECRET is not set — the Neon Auth proxy will return 503.',
'Generate one: openssl rand -base64 32'
);
}

// -------------------------------------------------------------------- smtp
if (!String(env.SMTP_HOST || '').trim()) {
  warn(
    'SMTP is not configured — legacy verification/reset links are logged to the console (Neon Auth sends its own mail; custom SMTP is set in the Neon Console for production).',
    'Set SMTP_HOST / SMTP_USER / SMTP_PASS / SMTP_FROM only for legacy app mail.'
  );
} else {
  console.log(` ✓ SMTP configured (${env.SMTP_HOST}:${env.SMTP_PORT || 587})`);
}

console.log('\n ✓ Environment looks good\n');
