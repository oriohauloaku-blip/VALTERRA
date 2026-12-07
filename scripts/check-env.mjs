#!/usr/bin/env node
/**
 * Verifies the server-side Supabase config that deposit settlement depends on.
 *
 *   npm run check:env
 *
 * Settlement (POST /api/admin-users { action: 'approve_deposit' }) runs with the
 * service_role key. Without it getServerConfig() throws and every settle returns
 * 500 "Server is not configured", so the deposit stays Pending and no balance is
 * credited. This script fails loudly instead of letting that surface mid-settle.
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

const url = String(
  env.NEXT_PUBLIC_SUPABASE_URL || env.VITE_SUPABASE_URL || env.SUPABASE_URL || ''
).trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

const fail = (msg, hint) => {
  console.error(`\n  ✗ ${msg}`);
  if (hint) console.error(`    ${hint}`);
  console.error('');
  process.exit(1);
};

if (!url) fail('Supabase URL is missing.', 'Set NEXT_PUBLIC_SUPABASE_URL in .env');

if (!serviceKey) {
  fail(
    'SUPABASE_SERVICE_ROLE_KEY is empty - deposit settlement cannot work.',
    [
      'Get it from: Supabase Dashboard > Project Settings > API > Project API keys > service_role (secret).',
      'Then set it in .env (never commit it):',
      '  SUPABASE_SERVICE_ROLE_KEY="<service_role key>"',
      'Restart `npm run dev` afterwards - Next.js only reads .env at boot.'
    ].join('\n    ')
  );
}

// A publishable/anon key here is the most common mistake: it authenticates but
// cannot bypass RLS, so the settle's profile PATCH silently affects 0 rows.
const looksLikeJwt = serviceKey.split('.').length === 3;
if (looksLikeJwt) {
  try {
    const payload = JSON.parse(Buffer.from(serviceKey.split('.')[1], 'base64url').toString('utf8'));
    if (payload.role && payload.role !== 'service_role') {
      fail(
        `SUPABASE_SERVICE_ROLE_KEY is a "${payload.role}" key, not service_role.`,
        'Copy the service_role secret, not the anon/publishable key.'
      );
    }
  } catch (e) {
    fail('SUPABASE_SERVICE_ROLE_KEY is not a readable JWT.', 'Re-copy the service_role key from the dashboard.');
  }
} else if (!serviceKey.startsWith('sb_secret_')) {
  fail(
    'SUPABASE_SERVICE_ROLE_KEY does not look like a service_role key.',
    'Expected a JWT (eyJ...) or a secret key (sb_secret_...).'
  );
}

let res;
try {
  res = await fetch(`${url}/rest/v1/profiles?select=id&limit=1`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
  });
} catch (e) {
  fail(`Could not reach ${url}: ${e.message}`, 'Check the URL and your network.');
}

if (!res.ok) {
  const body = await res.text().catch(() => '');
  fail(
    `Supabase rejected the service key (HTTP ${res.status}).`,
    body.slice(0, 300) || 'Re-copy the service_role key from the dashboard.'
  );
}

console.log(`\n  ✓ ${url} reachable`);
console.log('  ✓ SUPABASE_SERVICE_ROLE_KEY is a service_role key and can read profiles');
console.log('  ✓ Deposit settlement is configured\n');
