// Drives the real signup form in headless Chrome with the auth API stubbed,
// so the post-signup navigation can be tested without a live database.
// Usage: node scripts/debug-signup.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.argv.slice(2).find(a => a.startsWith('http')) || 'http://localhost:3200';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9340 + Math.floor(Math.random() * 40);

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-gpu',
  '--window-size=1280,900',
  '--user-data-dir=' + process.env.TEMP + '/vt-cdp-' + Date.now(),
  `${BASE}/#signup`
], { stdio: 'ignore' });

let ws, id = 0;
const pending = new Map();
const logs = [];

function send(method, params = {}) {
  const msgId = ++id;
  ws.send(JSON.stringify({ id: msgId, method, params }));
  return new Promise((resolve) => pending.set(msgId, resolve));
}

async function findTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find(t => t.type === 'page' && t.url.includes('localhost'));
      if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch (e) {}
    await sleep(300);
  }
  throw new Error('Chrome did not expose the app target');
}

const wsUrl = await findTarget();
ws = new WebSocket(wsUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg.result);
    pending.delete(msg.id);
    return;
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    logs.push(`[console.${msg.params.type}] ` + msg.params.args.map(a => a.value ?? a.description ?? a.type).join(' ').slice(0, 300));
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    logs.push(`[exception] ${(d.exception?.description || d.text || '').slice(0, 300)}`);
  }
});

await send('Runtime.enable');

const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (!r) return { error: 'no result' };
  if (r.exceptionDetails) return { error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 400) };
  return { value: r.result?.value };
};

let ready = false;
for (let i = 0; i < 40; i++) {
  const r = await evaluate(`typeof window.completeRegistration === 'function' && !!document.getElementById('kycEmail')`);
  if (r.value === true) { ready = true; break; }
  await sleep(500);
}
console.log('app ready:', ready);
if (!ready) { ws.close(); chrome.kill(); process.exit(1); }

const email = `cdp-${Date.now()}@gmail.com`;
console.log('email:', email);

// Stub the auth API so the UI path is tested independently of the database.
// Pass --real to hit the live API instead.
const REAL = process.argv.includes('--real');
const stub = await evaluate(`(() => {
  const REAL = ${REAL};
  const realFetch = window.fetch.bind(window);
  window.__calls = [];
  window.fetch = async (input, init) => {
    if (REAL) return realFetch(input, init);
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    window.__calls.push((init && init.method || 'GET') + ' ' + url);
    const json = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/api/auth/register')) {
      if (${process.argv.includes('--fail')}) return json({ success: false, error: 'Could not create the account' }, 500);
      return json({ success: true, user: { id: 'stub-user-1', email: ${JSON.stringify(email)}, full_name: 'CDP Tester', is_verified: false, verification_status: 'pending' }, verification_required: true }, 201);
    }
    if (url.includes('/api/verify-email')) return json({ success: true }, 200);
    if (url.includes('/api/auth/sign-out') || url.includes('/api/auth/logout')) return json({ success: true }, 200);
    if (url.includes('/api/auth/me')) return json({ success: false }, 401);
    if (url.includes('/api/')) return json({ success: true }, 200);
    return realFetch(input, init);
  };
  const set = (id, v) => { const el = document.getElementById(id); if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } return !!el; };
  return {
    name: set('kycFullName', 'CDP Tester'),
    email: set('kycEmail', ${JSON.stringify(email)}),
    phone: set('kycPhone', '+15550001111'),
    pass: set('kycPassword', 'Cdp-Test-2026!'),
    confirm: set('kycPasswordConfirm', 'Cdp-Test-2026!')
  };
})()`);
console.log('fields found:', JSON.stringify(stub.value || stub.error));

const submit = await evaluate(`(async () => {
  const before = document.querySelector('.page-view.active')?.id;
  let ret;
  try { ret = await window.completeRegistration(); } catch (e) { ret = 'THREW: ' + e.message; }
  await new Promise(r => setTimeout(r, 3000));
  return {
    before,
    returned: ret,
    after: document.querySelector('.page-view.active')?.id,
    hash: location.hash,
    verifyEmailText: document.getElementById('verifyEmailDisplay')?.innerText?.trim(),
    pendingEmail: sessionStorage.getItem('valterra_pending_email'),
    calls: window.__calls
  };
})()`);
console.log('result:', JSON.stringify(submit.value || submit.error, null, 2));

console.log('\n--- browser logs (last 20) ---');
console.log(logs.slice(-20).join('\n'));

ws.close();
chrome.kill();
process.exit(0);
