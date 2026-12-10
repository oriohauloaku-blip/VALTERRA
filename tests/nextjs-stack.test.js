import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { getPublicEnv } from '../lib/env.js';
import { handleAdminUsers } from '../server/admin-users.js';
import { handleUpdateWallet } from '../server/wallet.js';
import { createFakeDb } from './helpers/fake-db.js';

test('Next.js stack: public env exposes only browser-safe values', () => {
  const fromNext = getPublicEnv({
    NEXT_PUBLIC_RECAPTCHA_SITE_KEY: 'site_key_next',
    NEXT_PUBLIC_APP_URL: 'https://valterra.test/'
  });
  assert.equal(fromNext.recaptchaSiteKey, 'site_key_next');
  assert.equal(fromNext.appUrl, 'https://valterra.test', 'trailing slash is stripped');

  const fromLegacy = getPublicEnv({
    VITE_RECAPTCHA_SITE_KEY: 'site_key_vite',
    APP_URL: 'https://legacy.test'
  });
  assert.equal(fromLegacy.recaptchaSiteKey, 'site_key_vite');
  assert.equal(fromLegacy.appUrl, 'https://legacy.test');

  const fallback = getPublicEnv({});
  assert.ok(fallback.recaptchaSiteKey.length > 0, 'the reCAPTCHA site key has a default');
  assert.equal(fallback.appUrl, '');

  // Nothing secret may leak into the browser bundle.
  const leaked = getPublicEnv({
    DATABASE_URL: 'postgresql://u:p@h/db',
    SESSION_SECRET: 'shh',
    SMTP_PASS: 'shh',
    RECAPTCHA_SECRET_KEY: 'shh'
  });
  assert.deepEqual(Object.keys(leaked).sort(), ['appUrl', 'recaptchaSiteKey']);
  assert.equal(JSON.stringify(leaked).includes('shh'), false);
  assert.equal(JSON.stringify(leaked).includes('postgresql://'), false);
});

test('Next.js stack: Vercel config, App Router routes and proxy stay aligned', () => {
  const vercel = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
  assert.equal(vercel.framework, 'nextjs');
  assert.equal(vercel.outputDirectory, '.next', 'Vercel config must override any legacy dist Output Directory with .next');
  assert.equal(fs.existsSync(path.resolve('api')), false, 'Legacy root api/ directory must be removed to avoid Vercel collision with app/api/');
  assert.equal(fs.existsSync(path.resolve('functions')), false, 'The Cloudflare Pages functions/ tree is gone; app/api/ is the only backend');

  const requiredRoutes = [
    'app/layout.js',
    'app/[[...slug]]/page.js',
    'app/api/admin-users/route.js',
    'app/api/platform-state/route.js',
    'app/api/update-wallet/route.js',
    'app/api/verify-email/route.js',
    'app/api/verify-recaptcha/route.js',
    'app/api/auth/register/route.js',
    'app/api/auth/login/route.js',
    'app/api/auth/logout/route.js',
    'app/api/auth/me/route.js',
    'app/api/auth/verify-email/route.js',
    'app/api/auth/forgot-password/route.js',
    'app/api/auth/reset-password/route.js',
    'app/api/auth/change-password/route.js',
    'app/api/auth/resend-verification/route.js',
    'app/api/profile/route.js',
    'app/api/wallets/route.js',
    'app/api/transactions/route.js',
    'proxy.js',
    'next.config.mjs',
    'db/schema.sql'
  ];
  for (const rel of requiredRoutes) {
    assert.equal(fs.existsSync(path.resolve(rel)), true, `Expected Next.js file to exist: ${rel}`);
  }

  const proxySrc = fs.readFileSync(path.resolve('proxy.js'), 'utf8');
  assert.match(proxySrc, /export async function proxy/, 'Next.js 16 convention requires exported proxy function');
});

test('Next.js stack: no Supabase dependency remains in the source tree', () => {
  const banned = [
    'lib/supabase',
    'public/js/supabase.js',
    'public/js/supabase-client.js',
    'supabase-schema.sql',
    'sql'
  ];
  for (const rel of banned) {
    assert.equal(fs.existsSync(path.resolve(rel)), false, `Supabase artefact still present: ${rel}`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  const deps = Object.keys(pkg.dependencies || {});
  assert.equal(deps.some((d) => d.includes('supabase')), false, 'no Supabase package may be a dependency');
  for (const required of ['pg', 'bcryptjs', 'nodemailer']) {
    assert.equal(deps.includes(required), true, `${required} must be a dependency`);
  }
  assert.equal(pkg.scripts['db:migrate'], 'node --env-file=.env scripts/migrate.mjs');
  assert.equal(pkg.scripts['db:seed-admin'], 'node --env-file=.env scripts/seed-admin.mjs');
});

test('Next.js stack: shared /api/admin-users and /api/update-wallet handlers enforce fail-closed RBAC', async () => {
  const world = createFakeDb({
    users: [
      { id: 'adm-1', email: 'admin@valterra.test', is_admin: true, is_verified: true, verification_status: 'verified', status: 'active' },
      { id: 'usr-1', email: 'investor@valterra.test', is_admin: false, is_verified: true, verification_status: 'verified', status: 'active' }
    ],
    system_wallets: [{ symbol: 'BTC', address: 'bc1qold', network: 'Bitcoin', is_active: true }]
  });
  const adminToken = world.seedSession('adm-1');
  const investorToken = world.seedSession('usr-1');

  const noAuthUsers = await handleAdminUsers({ method: 'GET', authorization: '', env: {}, db: world.db });
  assert.equal(noAuthUsers.status, 401);

  const noAuthWallet = await handleUpdateWallet({
    method: 'PATCH',
    authorization: '',
    body: { symbol: 'BTC', address: 'bc1qtest' },
    env: {},
    db: world.db
  });
  assert.equal(noAuthWallet.status, 401);

  const investorWallet = await handleUpdateWallet({
    method: 'PATCH',
    authorization: `Bearer ${investorToken}`,
    body: { symbol: 'BTC', address: 'bc1qtest' },
    env: {},
    db: world.db
  });
  assert.equal(investorWallet.status, 403, 'an investor cannot rewrite a deposit wallet');

  const platformStateRejected = await handleUpdateWallet({
    method: 'PATCH',
    authorization: `Bearer ${adminToken}`,
    body: { symbol: 'PLATFORM_STATE', address: '{}' },
    env: {},
    db: world.db
  });
  assert.equal(platformStateRejected.status, 400);

  const ok = await handleUpdateWallet({
    method: 'PATCH',
    authorization: `Bearer ${adminToken}`,
    body: { symbol: 'BTC', address: 'bc1qnew' },
    env: {},
    db: world.db
  });
  assert.equal(ok.status, 200);
  assert.equal(world.tables.system_wallets[0].address, 'bc1qnew');
});

test('Next.js stack: public/js/main.js routes clean pathnames (/admin, /dashboard, /signin) without hash', async () => {
  const mainSrc = fs.readFileSync(path.resolve('public/js/main.js'), 'utf8');
  const winListeners = {};
  const navCalls = [];
  const docEl = {
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    id: '',
    dataset: {},
    style: {},
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { width: 300, height: 150, top: 0, left: 0 }; },
    getContext() {
      return new Proxy({}, {
        get(_target, prop) {
          if (prop === 'measureText') return () => ({ width: 0 });
          if (prop === 'createLinearGradient') return () => ({ addColorStop() {} });
          return () => {};
        }
      });
    }
  };
  const ctx = {
    window: null,
    URL,
    URLSearchParams,
    document: {
      readyState: 'interactive',
      body: docEl,
      documentElement: docEl,
      createElement: () => docEl,
      getElementById: (id) => (id === 'view-admin' || id === 'view-signin' ? { ...docEl, id } : docEl),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    addEventListener: (evt, fn) => {
      winListeners[evt] = fn;
    },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { clipboard: { writeText: async () => {} } },
    location: { hash: '', search: '', pathname: '/signin', href: 'http://localhost:3000/signin' },
    history: { pushState() {}, replaceState() {} },
    requestAnimationFrame: () => 1,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout() {},
    scrollTo() {},
    IntersectionObserver: function () { return { observe() {}, disconnect() {} }; },
    setInterval: () => 0,
    clearInterval() {},
    updateHeaderAuthUI() {},
    isInvestorLoggedIn: () => false,
    isAdminAuthenticated: () => false
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(mainSrc, ctx, { filename: 'public/js/main.js' });

  assert.equal(typeof winListeners.hashchange, 'function');
  const origNav = ctx.navigateTo;
  ctx.navigateTo = (page, hist) => {
    navCalls.push({ page, hist });
    return origNav(page, hist);
  };
  ctx.location.pathname = '/admin';
  ctx.location.hash = '';
  winListeners.hashchange();
  assert.equal(navCalls.some((c) => c.page === 'admin'), true, 'Empty hash must resolve pathname /admin');
});
