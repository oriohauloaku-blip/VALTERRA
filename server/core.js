// Shared server-side logic for the Vercel (`api/`) and Cloudflare Pages (`functions/api/`) handlers.
//
// The Supabase service-role key lives only here, read from the host environment.
// It must never be shipped to the browser.

const DEFAULT_SUPABASE_URL = 'https://tnqckqezqbumqdriwcsx.supabase.co';
const PLATFORM_STATE_SYMBOL = 'PLATFORM_STATE';
const MAX_RECORD_BYTES = 16 * 1024;
const MAX_INVESTMENTS = 200;
const MAX_TRANSACTIONS_PER_USER = 500;
const MAX_WRITE_ATTEMPTS = 8;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// --------------------------------------------------------------------------
// Configuration
// --------------------------------------------------------------------------

export function getServerConfig(env = {}) {
  const url = String(env.VITE_SUPABASE_URL || env.SUPABASE_URL || DEFAULT_SUPABASE_URL)
    .trim()
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/+$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!serviceKey) {
    throw new HttpError(500, 'Server is not configured: SUPABASE_SERVICE_ROLE_KEY is missing');
  }
  return { url, serviceKey };
}

function serviceHeaders(cfg, extra = {}) {
  return Object.assign(
    {
      apikey: cfg.serviceKey,
      Authorization: `Bearer ${cfg.serviceKey}`,
      'Content-Type': 'application/json'
    },
    extra
  );
}

// --------------------------------------------------------------------------
// Caller authentication
// --------------------------------------------------------------------------

/**
 * Resolve the caller from an `Authorization: Bearer <supabase access token>` header.
 * Returns null when the header is missing or the token is not valid.
 * Admin status comes from `profiles.is_admin` (read with the service key, so the
 * caller cannot influence it).
 */
export async function getCaller(cfg, authorizationHeader, fetchImpl = fetch) {
  const match = /^Bearer\s+(.+)$/i.exec(String(authorizationHeader || '').trim());
  if (!match) return null;
  const token = match[1].trim();
  if (!token || token === cfg.serviceKey) return null;

  const userRes = await fetchImpl(`${cfg.url}/auth/v1/user`, {
    headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${token}` }
  });
  if (!userRes.ok) return null;
  const user = await userRes.json().catch(() => null);
  if (!user || !user.id) return null;

  const profRes = await fetchImpl(
    `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=id,email,is_admin`,
    { headers: serviceHeaders(cfg) }
  );
  const rows = profRes.ok ? await profRes.json().catch(() => []) : [];
  const profile = Array.isArray(rows) ? rows[0] : null;

  return {
    id: user.id,
    email: String(user.email || (profile && profile.email) || '').trim().toLowerCase(),
    isAdmin: Boolean(profile && profile.is_admin === true)
  };
}

export function requireCaller(caller) {
  if (!caller) throw new HttpError(401, 'Authentication required');
  return caller;
}

export function requireAdmin(caller) {
  requireCaller(caller);
  if (!caller.isAdmin) throw new HttpError(403, 'Administrator access required');
  return caller;
}

// --------------------------------------------------------------------------
// /api/admin-users access rules
// --------------------------------------------------------------------------

const SELF_EDITABLE_PROFILE_FIELDS = ['full_name', 'phone', 'balance', 'selected_plan', 'tier'];
const PUBLIC_SIGNUP_FIELDS = ['email', 'password', 'full_name', 'phone', 'selected_plan'];

function pick(obj, keys) {
  const out = {};
  keys.forEach((k) => {
    if (obj && obj[k] !== undefined) out[k] = obj[k];
  });
  return out;
}

/**
 * Decide whether a request to /api/admin-users may proceed, and return the
 * (possibly reduced) body the legacy handler should see.
 *
 * - GET / DELETE: administrators only.
 * - POST create by an administrator: unchanged.
 * - POST create without an admin token: public sign-up fallback. Only identity
 *   fields are kept, so a caller cannot set balance, status or verification.
 * - PATCH / POST update: administrators may edit anyone. An investor may edit
 *   only their own row, and only the fields the dashboard already writes.
 */
export function authorizeAdminUsersRequest(method, body, caller) {
  const m = String(method || '').toUpperCase();
  const data = body && typeof body === 'object' ? body : {};

  if (m === 'GET' || m === 'DELETE') {
    requireAdmin(caller);
    return data;
  }

  if (m === 'POST' && (data.action === 'create' || (!data.id && data.email))) {
    if (caller && caller.isAdmin) return data;
    const signup = pick(data, PUBLIC_SIGNUP_FIELDS);
    if (!signup.email || typeof signup.email !== 'string') {
      throw new HttpError(400, 'Email is required to create an account');
    }
    if (typeof signup.password !== 'string' || signup.password.length < 8) {
      throw new HttpError(400, 'A password of at least 8 characters is required');
    }
    signup.action = 'create';
    return signup;
  }

  if (m === 'PATCH' || m === 'POST') {
    requireCaller(caller);
    if (caller.isAdmin) return data;
    if (!data.id || data.id !== caller.id) {
      throw new HttpError(403, 'You can only update your own account');
    }
    return Object.assign({ id: caller.id }, pick(data, SELF_EDITABLE_PROFILE_FIELDS));
  }

  throw new HttpError(405, 'Method not allowed');
}

// --------------------------------------------------------------------------
// PLATFORM_STATE storage with optimistic concurrency
// --------------------------------------------------------------------------

async function readStateRow(cfg, fetchImpl) {
  const res = await fetchImpl(
    `${cfg.url}/rest/v1/system_wallets?symbol=eq.${PLATFORM_STATE_SYMBOL}&select=address,updated_at`,
    { headers: serviceHeaders(cfg) }
  );
  if (!res.ok) throw new HttpError(502, `Could not read platform state (${res.status})`);
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) return null;
  let state = {};
  try {
    state = JSON.parse(rows[0].address || '{}') || {};
  } catch (e) {
    throw new HttpError(500, 'Platform state is not valid JSON');
  }
  return { state, version: rows[0].updated_at };
}

async function createStateRow(cfg, fetchImpl) {
  await fetchImpl(`${cfg.url}/rest/v1/system_wallets`, {
    method: 'POST',
    headers: serviceHeaders(cfg, { Prefer: 'resolution=ignore-duplicates' }),
    body: JSON.stringify({
      symbol: PLATFORM_STATE_SYMBOL,
      name: 'Platform State',
      network: 'internal',
      address: '{}',
      is_active: false
    })
  });
}

export async function readPlatformState(cfg, fetchImpl = fetch) {
  const row = await readStateRow(cfg, fetchImpl);
  return row ? row.state : {};
}

function nextVersion(previous) {
  let now = Date.now();
  const prev = Date.parse(previous || '');
  if (!Number.isNaN(prev) && now <= prev) now = prev + 1;
  return new Date(now).toISOString();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Apply `mutator(state)` to the PLATFORM_STATE row atomically.
 *
 * The write only succeeds if `updated_at` still matches the value we read
 * (compare-and-swap). If another device wrote in between, we re-read and
 * re-apply instead of overwriting their change.
 */
export async function mutatePlatformState(cfg, mutator, fetchImpl = fetch) {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    let row = await readStateRow(cfg, fetchImpl);
    if (!row) {
      await createStateRow(cfg, fetchImpl);
      row = await readStateRow(cfg, fetchImpl);
      if (!row) throw new HttpError(500, 'Could not create platform state');
    }

    const result = mutator(row.state);
    const newVersion = nextVersion(row.version);
    const res = await fetchImpl(
      `${cfg.url}/rest/v1/system_wallets?symbol=eq.${PLATFORM_STATE_SYMBOL}&updated_at=eq.${encodeURIComponent(row.version)}`,
      {
        method: 'PATCH',
        headers: serviceHeaders(cfg, { Prefer: 'return=representation' }),
        body: JSON.stringify({ address: JSON.stringify(row.state), updated_at: newVersion })
      }
    );
    if (!res.ok) throw new HttpError(502, `Could not write platform state (${res.status})`);
    const written = await res.json().catch(() => []);
    if (Array.isArray(written) && written.length === 1) {
      return { state: row.state, result };
    }
    // Someone else wrote first. Back off and retry against the newer state.
    await sleep(15 * 2 ** attempt + Math.floor(Math.random() * 25));
  }
  throw new HttpError(409, 'Platform state is busy, please retry');
}

// --------------------------------------------------------------------------
// Platform state operations (pure functions, unit tested)
// --------------------------------------------------------------------------

const LISTS = {
  deposit: ['platformDeposits', 'pendingDeposits'],
  withdrawal: ['platformWithdrawals', 'pendingWithdrawals']
};
const TOMBSTONES = {
  user: 'deletedUsers',
  deposit: 'deletedDeposits',
  withdrawal: 'deletedWithdrawals'
};

const lower = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

function assertSize(value, label) {
  const size = JSON.stringify(value === undefined ? null : value).length;
  if (size > MAX_RECORD_BYTES * 8) throw new HttpError(413, `${label} is too large`);
}

function assertRecord(rec, label) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) {
    throw new HttpError(400, `${label} must be an object`);
  }
  if (typeof rec.id !== 'string' || !rec.id || rec.id.length > 80) {
    throw new HttpError(400, `${label} needs a string id`);
  }
  if (JSON.stringify(rec).length > MAX_RECORD_BYTES) {
    throw new HttpError(413, `${label} is too large`);
  }
}

function ownsRecord(caller, rec) {
  if (!rec) return false;
  if (rec.userId && rec.userId === caller.id) return true;
  return Boolean(caller.email && lower(rec.userEmail) === caller.email);
}

function getList(state, kind) {
  const [primary, secondary] = LISTS[kind];
  if (Array.isArray(state[primary])) return state[primary];
  if (Array.isArray(state[secondary])) return state[secondary];
  return [];
}

function setList(state, kind, list) {
  const [primary, secondary] = LISTS[kind];
  state[primary] = list;
  state[secondary] = list;
}

function tombstoneList(state, category) {
  const key = TOMBSTONES[category];
  if (!Array.isArray(state[key])) state[key] = [];
  return state[key];
}

function upsertRecord(state, kind, incoming, caller) {
  assertRecord(incoming, kind);
  const rec = Object.assign({}, incoming);
  if (tombstoneList(state, kind).includes(rec.id)) {
    throw new HttpError(410, `${kind} ${rec.id} was deleted`);
  }

  const list = getList(state, kind).slice();
  const idx = list.findIndex((r) => r && r.id === rec.id);
  const existing = idx === -1 ? null : list[idx];

  if (!caller.isAdmin) {
    if (existing && !ownsRecord(caller, existing)) {
      throw new HttpError(403, `You cannot modify ${kind} ${rec.id}`);
    }
    rec.userId = caller.id;
    rec.userEmail = caller.email;
    if (existing) {
      if (existing.status && existing.status !== 'Pending') {
        throw new HttpError(409, `${kind} ${rec.id} has already been processed`);
      }
      rec.status = existing.status || 'Pending';
    } else {
      rec.status = 'Pending';
    }
  }

  if (idx === -1) list.unshift(rec);
  else list[idx] = rec;
  setList(state, kind, list);
  return rec;
}

function resolveUserKeys(op, caller) {
  if (caller.isAdmin) {
    const userId = typeof op.userId === 'string' ? op.userId : '';
    const email = lower(op.email);
    if (!userId && !email) throw new HttpError(400, 'userId or email is required');
    return { userId, email };
  }
  if (op.userId && op.userId !== caller.id) {
    throw new HttpError(403, 'You can only change your own records');
  }
  return { userId: caller.id, email: caller.email };
}

function writeKeyed(map, { userId, email }, value) {
  if (userId) {
    map[userId] = value;
    map[userId.toLowerCase()] = value;
  }
  if (email) map[email] = value;
}

function readKeyed(map, userId, email) {
  if (!map || typeof map !== 'object') return undefined;
  if (userId && map[userId] !== undefined) return map[userId];
  if (userId && map[userId.toLowerCase()] !== undefined) return map[userId.toLowerCase()];
  if (email && map[email] !== undefined) return map[email];
  return undefined;
}

function txKey(tx) {
  return [tx && tx.txid, tx && tx.type, tx && tx.date].join('|');
}

export function applyOperation(state, op, caller) {
  if (!op || typeof op !== 'object') throw new HttpError(400, 'Operation must be an object');

  switch (op.op) {
    case 'upsertDeposit':
      return upsertRecord(state, 'deposit', op.record, caller);

    case 'upsertWithdrawal':
      return upsertRecord(state, 'withdrawal', op.record, caller);

    case 'setInvestments': {
      if (!Array.isArray(op.investments) || op.investments.length > MAX_INVESTMENTS) {
        throw new HttpError(400, 'investments must be an array');
      }
      assertSize(op.investments, 'investments');
      const keys = resolveUserKeys(op, caller);
      if (!state.userInvestments || typeof state.userInvestments !== 'object') state.userInvestments = {};
      writeKeyed(state.userInvestments, keys, op.investments);
      return { ok: true };
    }

    case 'addTransaction': {
      const tx = op.transaction;
      if (!tx || typeof tx !== 'object' || Array.isArray(tx)) throw new HttpError(400, 'transaction must be an object');
      if (JSON.stringify(tx).length > MAX_RECORD_BYTES) throw new HttpError(413, 'transaction is too large');
      const keys = resolveUserKeys(op, caller);
      const ownerKey = keys.userId || keys.email;
      if (!state.userTransactions || typeof state.userTransactions !== 'object') state.userTransactions = {};
      const current = Array.isArray(state.userTransactions[ownerKey]) ? state.userTransactions[ownerKey] : [];
      const key = txKey(tx);
      const next = [tx].concat(current.filter((t) => txKey(t) !== key)).slice(0, MAX_TRANSACTIONS_PER_USER);
      state.userTransactions[ownerKey] = next;
      return { ok: true };
    }

    case 'setTransactions': {
      if (!Array.isArray(op.transactions) || op.transactions.length > MAX_TRANSACTIONS_PER_USER) {
        throw new HttpError(400, 'transactions must be an array');
      }
      assertSize(op.transactions, 'transactions');
      const keys = resolveUserKeys(op, caller);
      const ownerKey = keys.userId || keys.email;
      if (!state.userTransactions || typeof state.userTransactions !== 'object') state.userTransactions = {};
      state.userTransactions[ownerKey] = op.transactions;
      return { ok: true };
    }

    case 'setVerification': {
      requireAdmin(caller);
      const keys = resolveUserKeys(op, caller);
      if (!state.userVerifications || typeof state.userVerifications !== 'object') state.userVerifications = {};
      writeKeyed(state.userVerifications, keys, Boolean(op.verified));
      return { ok: true };
    }

    case 'setAdminSettings': {
      requireAdmin(caller);
      const pin = op.masterPin !== undefined ? String(op.masterPin).trim() : '';
      if (pin && !/^[0-9]{4,8}$/.test(pin)) {
        throw new HttpError(400, 'Master PIN must be 4 to 8 numeric digits');
      }
      if (!state.adminSettings || typeof state.adminSettings !== 'object') state.adminSettings = {};
      if (pin) state.adminSettings.masterPin = pin;
      return { ok: true };
    }

    case 'tombstone': {
      requireAdmin(caller);
      const category = op.category;
      if (!TOMBSTONES[category]) throw new HttpError(400, 'Unknown tombstone category');
      const list = tombstoneList(state, category);
      const ids = [];
      if (typeof op.id === 'string' && op.id) ids.push(op.id, op.id.toLowerCase());
      if (category === 'user' && op.email) ids.push(lower(op.email));
      ids.forEach((v) => {
        if (v && !list.includes(v)) list.push(v);
      });
      if (LISTS[category] && op.id) {
        setList(state, category, getList(state, category).filter((r) => r && r.id !== op.id));
      }
      return { ok: true };
    }

    default:
      throw new HttpError(400, `Unknown operation: ${op.op}`);
  }
}

/**
 * What a caller is allowed to read from the platform state.
 * Admins get everything. Investors get only their own records.
 * `null` means "the server has no copy yet", which tells the client to keep its
 * local data and upload it, instead of wiping it.
 */
export function viewFor(state, caller) {
  if (caller.isAdmin) return { role: 'admin', state };

  const own = (r) => ownsRecord(caller, r);
  const investments = readKeyed(state.userInvestments, caller.id, caller.email);
  const verified = readKeyed(state.userVerifications, caller.id, caller.email);
  const txs = state.userTransactions
    ? state.userTransactions[caller.id] || state.userTransactions[caller.email]
    : undefined;

  return {
    role: 'investor',
    investments: Array.isArray(investments) ? investments : null,
    transactions: Array.isArray(txs) ? txs : null,
    verified: verified === undefined ? null : Boolean(verified),
    deposits: getList(state, 'deposit').filter(own),
    withdrawals: getList(state, 'withdrawal').filter(own)
  };
}

// --------------------------------------------------------------------------
// /api/platform-state request handler (host independent)
// --------------------------------------------------------------------------

export async function handlePlatformState({ method, authorization, body, env, fetchImpl = fetch }) {
  try {
    const m = String(method || '').toUpperCase();
    if (m !== 'GET' && m !== 'POST') throw new HttpError(405, 'Method not allowed');

    const cfg = getServerConfig(env);
    const caller = requireCaller(await getCaller(cfg, authorization, fetchImpl));

    if (m === 'GET') {
      const state = await readPlatformState(cfg, fetchImpl);
      return { status: 200, body: Object.assign({ success: true }, viewFor(state, caller)) };
    }

    const data = body && typeof body === 'object' ? body : {};
    const ops = Array.isArray(data.ops) ? data.ops : [data];
    if (ops.length === 0 || ops.length > 50) throw new HttpError(400, 'Send between 1 and 50 operations');

    const { state, result } = await mutatePlatformState(
      cfg,
      (s) => ops.map((op) => applyOperation(s, op, caller)),
      fetchImpl
    );
    return {
      status: 200,
      body: Object.assign({ success: true, results: result }, viewFor(state, caller))
    };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return { status, body: { success: false, error: err.message || 'Internal error' } };
  }
}

/**
 * Gate in front of the legacy /api/admin-users handlers.
 * Returns { ok: true, body } to continue, or { ok: false, status, body } to reject.
 */
export async function guardAdminUsers({ method, authorization, body, env, fetchImpl = fetch }) {
  try {
    const cfg = getServerConfig(env);
    const caller = await getCaller(cfg, authorization, fetchImpl);
    const allowedBody = authorizeAdminUsersRequest(method, body, caller);
    return { ok: true, body: allowedBody, caller };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return { ok: false, status, body: { success: false, error: err.message || 'Internal error' } };
  }
}

/** Gate for admin-only endpoints such as /api/update-wallet. */
export async function guardAdminOnly({ authorization, env, fetchImpl = fetch }) {
  try {
    const cfg = getServerConfig(env);
    requireAdmin(await getCaller(cfg, authorization, fetchImpl));
    return { ok: true };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return { ok: false, status, body: { success: false, error: err.message || 'Internal error' } };
  }
}
