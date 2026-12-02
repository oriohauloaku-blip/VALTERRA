import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { getPublicEnv } from '../lib/env.js';
import { handleAdminUsers } from '../server/admin-users.js';
import { handleUpdateWallet } from '../server/wallet.js';

test('Next.js stack: env resolution preserves both NEXT_PUBLIC_* and legacy VITE_* Supabase & reCAPTCHA keys', () => {
  const fromNext = getPublicEnv({
    NEXT_PUBLIC_SUPABASE_URL: 'https://custom.supabase.co/',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_custom',
    NEXT_PUBLIC_RECAPTCHA_SITE_KEY: 'site_key_next'
  });
  assert.equal(fromNext.supabaseUrl, 'https://custom.supabase.co');
  assert.equal(fromNext.supabasePublishableKey, 'sb_publishable_custom');
  assert.equal(fromNext.recaptchaSiteKey, 'site_key_next');

  const fromVite = getPublicEnv({
    VITE_SUPABASE_URL: 'https://legacy.supabase.co/rest/v1/',
    VITE_SUPABASE_ANON_KEY: 'sb_anon_legacy',
    VITE_RECAPTCHA_SITE_KEY: 'site_key_vite'
  });
  assert.equal(fromVite.supabaseUrl, 'https://legacy.supabase.co');
  assert.equal(fromVite.supabasePublishableKey, 'sb_anon_legacy');
  assert.equal(fromVite.recaptchaSiteKey, 'site_key_vite');

  const fallback = getPublicEnv({});
  assert.equal(fallback.supabaseUrl, 'https://nhindofyuxoyojanqrib.supabase.co');
  assert.ok(fallback.supabasePublishableKey.startsWith('sb_publishable_'));
});

test('Next.js stack: Vercel config, App Router routes, proxy, and Cloudflare Pages functions stay aligned', () => {
  const vercel = JSON.parse(fs.readFileSync(path.resolve('vercel.json'), 'utf8'));
  assert.equal(vercel.framework, 'nextjs');
  assert.equal(vercel.outputDirectory, '.next', 'Vercel config must override any legacy dist Output Directory with .next');
  assert.equal(fs.existsSync(path.resolve('api')), false, 'Legacy root api/ directory must be removed to avoid Vercel collision with app/api/');

  const requiredRoutes = [
    'app/layout.js',
    'app/[[...slug]]/page.js',
    'app/api/admin-users/route.js',
    'app/api/platform-state/route.js',
    'app/api/update-wallet/route.js',
    'app/api/verify-email/route.js',
    'app/api/verify-recaptcha/route.js',
    'proxy.js',
    'next.config.mjs'
  ];
  for (const rel of requiredRoutes) {
    assert.equal(fs.existsSync(path.resolve(rel)), true, `Expected Next.js file to exist: ${rel}`);
  }

  const cfFunctions = [
    'functions/api/admin-users.js',
    'functions/api/platform-state.js',
    'functions/api/update-wallet.js',
    'functions/api/verify-email.js',
    'functions/api/verify-recaptcha.js'
  ];
  for (const rel of cfFunctions) {
    assert.equal(fs.existsSync(path.resolve(rel)), true, `Preserved Cloudflare Pages handler missing: ${rel}`);
  }

  const proxySrc = fs.readFileSync(path.resolve('proxy.js'), 'utf8');
  assert.match(proxySrc, /export async function proxy/, 'Next.js 16 convention requires exported proxy function');
});

test('Next.js stack: shared /api/admin-users and /api/update-wallet handlers enforce fail-closed RBAC', async () => {
  const noAuthUsers = await handleAdminUsers({
    method: 'GET',
    authorization: '',
    env: { SUPABASE_SERVICE_ROLE_KEY: 'srv_test', VITE_SUPABASE_URL: 'http://fake.supabase' },
    fetchImpl: async () => new Response('[]', { status: 200 })
  });
  assert.equal(noAuthUsers.status, 401);

  const noAuthWallet = await handleUpdateWallet({
    method: 'PATCH',
    authorization: '',
    body: { symbol: 'BTC', address: 'bc1qtest' },
    env: { SUPABASE_SERVICE_ROLE_KEY: 'srv_test', VITE_SUPABASE_URL: 'http://fake.supabase' },
    fetchImpl: async () => new Response('[]', { status: 200 })
  });
  assert.equal(noAuthWallet.status, 401);

  const platformStateRejected = await handleUpdateWallet({
    method: 'PATCH',
    authorization: 'Bearer admin_tok',
    body: { symbol: 'PLATFORM_STATE', address: '{}' },
    env: { SUPABASE_SERVICE_ROLE_KEY: 'srv_test', VITE_SUPABASE_URL: 'http://fake.supabase' },
    fetchImpl: async (url) => {
      if (String(url).includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: 'adm-1', email: 'info@valterracapitals.com' }), { status: 200 });
      }
      return new Response(JSON.stringify([{ id: 'adm-1', is_admin: true }]), { status: 200 });
    }
  });
  assert.equal(platformStateRejected.status, 400);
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
