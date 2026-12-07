// Shared server-side logic for the Vercel (`api/`) and Cloudflare Pages (`functions/api/`) handlers.
//
// The Supabase service-role key lives only here, read from the host environment.
// It must never be shipped to the browser.

const DEFAULT_SUPABASE_URL = 'https://nhindofyuxoyojanqrib.supabase.co';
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

/**
 * Resolve the configured Supabase project base URL from server environment variables.
 */
export function resolveSupabaseUrl(env = {}) {
  return String(
    env.VITE_SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL || DEFAULT_SUPABASE_URL
  )
    .trim()
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/+$/, '');
}

export function getServerConfig(env = {}) {
  const url = resolveSupabaseUrl(env);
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
const ADMIN_ONLY_POST_ACTIONS = new Set([
  'get_platform_state',
  'sync_platform_state',
  'approve_deposit',
  'reject_deposit',
  'approve_withdrawal',
  'get_pending_queue',
  'sync_pending_queue',
  'reset_pending_queue',
  'delete_pending_queue_item'
]);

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
    if (m === 'POST' && data.action && ADMIN_ONLY_POST_ACTIONS.has(String(data.action))) {
      throw new HttpError(403, 'Administrator access required');
    }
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
  if (email) { map[email] = value; try { map[String(email).trim().toLowerCase()] = value; } catch (_e) {} }
}

function readKeyed(map, userId, email) {
  if (!map || typeof map !== 'object') return undefined;
  if (userId && map[userId] !== undefined) return map[userId];
  if (userId && map[userId.toLowerCase()] !== undefined) return map[userId.toLowerCase()];
  if (email && map[email] !== undefined) return map[email]; if (email && map[String(email).trim().toLowerCase()] !== undefined) return map[String(email).trim().toLowerCase()];
  return undefined;
}

function stripKeyedOwner(map, ownerKeys) {
  if (!map || typeof map !== 'object') return;
  for (const k of Object.keys(map)) {
    if (ownerKeys.has(k) || ownerKeys.has(lower(k))) {
      delete map[k];
    }
  }
}

function purgePendingContracts(state, contractId, synthId) {
  if (!state.userInvestments || typeof state.userInvestments !== 'object') return;
  const suffix = synthId && String(synthId).startsWith('DEP-PLAN-')
    ? String(synthId).slice('DEP-PLAN-'.length)
    : '';
  Object.keys(state.userInvestments).forEach((k) => {
    if (!Array.isArray(state.userInvestments[k])) return;
    state.userInvestments[k] = state.userInvestments[k].filter((inv) => {
      if (!inv) return false;
      const st = lower(inv.status);
      const isPending = st === 'pending approval' || st === 'pending' || st === 'pending verification';
      if (!isPending) return true;
      if (contractId && inv.id === contractId) return false;
      if (suffix && String(inv.id || '').replace(/[^A-Za-z0-9]/g, '') === suffix) return false;
      return true;
    });
  });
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
      // Merge by contract id. A client that has not seen a contract (stale cache,
      // second device, yield write-back) can never delete it. Removal is explicit
      // via removeInvestment.
      const curRaw = readKeyed(state.userInvestments, keys.userId, keys.email);
      const cur = Array.isArray(curRaw) ? curRaw : [];
      const byId = new Map();
      cur.forEach((inv) => { if (inv && inv.id) byId.set(String(inv.id), inv); });
      op.investments.forEach((inv) => {
        if (!inv || typeof inv !== 'object' || !inv.id) return;
        byId.set(String(inv.id), Object.assign({}, byId.get(String(inv.id)) || {}, inv));
      });
      writeKeyed(state.userInvestments, keys, Array.from(byId.values()).slice(0, MAX_INVESTMENTS));
      return { ok: true };
    }

    case 'removeInvestment': {
      const keys = resolveUserKeys(op, caller);
      const contractId = op.contractId ? String(op.contractId) : '';
      if (!contractId) throw new HttpError(400, 'contractId is required');
      if (!state.userInvestments || typeof state.userInvestments !== 'object') return { ok: true };
      const curRaw = readKeyed(state.userInvestments, keys.userId, keys.email);
      if (!Array.isArray(curRaw)) return { ok: true };
      writeKeyed(state.userInvestments, keys, curRaw.filter((inv) => !inv || String(inv.id) !== contractId));
      return { ok: true };
    }

    case 'addTransaction': {
      const tx = op.transaction;
      if (!tx || typeof tx !== 'object' || Array.isArray(tx)) throw new HttpError(400, 'transaction must be an object');
      if (JSON.stringify(tx).length > MAX_RECORD_BYTES) throw new HttpError(413, 'transaction is too large');
      const keys = resolveUserKeys(op, caller);
      const ownerKeyUnused = keys.userId || keys.email;
      if (!state.userTransactions || typeof state.userTransactions !== 'object') state.userTransactions = {};
      const curRaw = readKeyed(state.userTransactions, keys.userId, keys.email); const curArr = Array.isArray(curRaw) ? curRaw : [];
      const key = txKey(tx);
      const next = [tx].concat(curArr.filter((t) => txKey(t) !== key)).slice(0, MAX_TRANSACTIONS_PER_USER);
      writeKeyed(state.userTransactions, keys, next);
      return { ok: true };
    }

    case 'setTransactions': {
      if (!Array.isArray(op.transactions) || op.transactions.length > MAX_TRANSACTIONS_PER_USER) {
        throw new HttpError(400, 'transactions must be an array');
      }
      assertSize(op.transactions, 'transactions');
      const keys = resolveUserKeys(op, caller);
      if (!state.userTransactions || typeof state.userTransactions !== 'object') state.userTransactions = {};
      // Union by txKey, client rows first so a client's newer status wins.
      // A stale client can never erase ledger rows it has not seen.
      const curRaw = readKeyed(state.userTransactions, keys.userId, keys.email);
      const cur = Array.isArray(curRaw) ? curRaw : [];
      const seen = new Set();
      const merged = [];
      op.transactions.concat(cur).forEach((tx) => {
        if (!tx || typeof tx !== 'object') return;
        const k = txKey(tx);
        if (seen.has(k)) return;
        seen.add(k);
        merged.push(tx);
      });
      writeKeyed(state.userTransactions, keys, merged.slice(0, MAX_TRANSACTIONS_PER_USER));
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
      if (category === 'user') {
        const ownerKeys = new Set([op.id, lower(op.id), lower(op.email)].filter(Boolean));
        stripKeyedOwner(state.userInvestments, ownerKeys);
        stripKeyedOwner(state.userTransactions, ownerKeys);
        stripKeyedOwner(state.userVerifications, ownerKeys);
        ['deposit', 'withdrawal'].forEach((kind) => {
          const tomb = tombstoneList(state, kind);
          const kept = [];
          for (const rec of getList(state, kind)) {
            if (!rec) continue;
            const matchesOwner = Boolean(
              (rec.userId && (ownerKeys.has(rec.userId) || ownerKeys.has(lower(rec.userId)))) ||
              (rec.userEmail && ownerKeys.has(lower(rec.userEmail)))
            );
            if (matchesOwner) {
              if (rec.id && !tomb.includes(rec.id)) tomb.push(rec.id);
              if (rec.contractId) {
                const synthId = `DEP-PLAN-${String(rec.contractId).replace(/[^A-Za-z0-9]/g, '')}`;
                if (!tomb.includes(synthId)) tomb.push(synthId);
              }
            } else {
              kept.push(rec);
            }
          }
          setList(state, kind, kept);
        });
      } else if (LISTS[category] && op.id) {
        const removed = getList(state, category).find((r) => r && r.id === op.id) || null;
        setList(state, category, getList(state, category).filter((r) => r && r.id !== op.id));
        if (category === 'deposit') {
          if (removed && removed.contractId) {
            const synthId = `DEP-PLAN-${String(removed.contractId).replace(/[^A-Za-z0-9]/g, '')}`;
            if (!list.includes(synthId)) list.push(synthId);
          }
          purgePendingContracts(state, removed && removed.contractId, op.id);
        }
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
  const txs = readKeyed(state.userTransactions, caller.id, caller.email);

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
// Unified pending_action_queue synchronization helpers
// --------------------------------------------------------------------------

export function normalizeQueueStatus(status) {
  const s = lower(status);
  if (s === 'completed' || s === 'approved' || s === 'settled') return 'Completed';
  if (s === 'rejected' || s === 'declined') return 'Rejected';
  return 'Pending';
}

export function formatPendingQueueRow(kind, r) {
  const isWd = kind === 'withdrawal';
  const normStatus = normalizeQueueStatus(r && r.status);
  const usdAmount = Number((r && (r.usdAmount ?? r.amount)) || 0);
  const rawUid = r && (r.userId || r.user_id);
  const userId = rawUid && String(rawUid).length > 20 ? String(rawUid) : null;
  const userName = (r && (r.userName || r.user_name)) || 'Valterra Investor';
  const userEmail = (r && (r.userEmail || r.user_email || r.email)) || '';
  const coin = (r && r.coin) || (isWd ? 'USDT' : 'BTC');
  const coinAmount = (r && (r.coinAmount || r.coin_amount)) || String(usdAmount);
  const network = (r && r.network) || (isWd ? 'TRC-20' : 'Bitcoin Network');
  const fundingMethod = (r && r.fundingMethod) || (network === 'Account Balance' ? 'balance' : 'crypto');
  const planName = isWd ? null : ((r && (r.planName || r.plan_name)) || 'Investment Plan');

  return {
    id: String(r.id),
    item_type: isWd ? 'withdrawal' : 'deposit',
    user_id: userId,
    user_name: userName,
    user_email: userEmail,
    amount: usdAmount,
    coin,
    coin_amount: coinAmount,
    network,
    tx_hash: isWd ? null : ((r && (r.txHash || r.tx_hash)) || ''),
    dest_address: isWd ? ((r && (r.destAddress || r.destination || r.dest_address)) || null) : null,
    plan_name: planName,
    status: normStatus,
    settled_at: (normStatus === 'Completed' || normStatus === 'Rejected')
      ? ((r && r.settled_at) || new Date().toISOString())
      : null,
    notes: JSON.stringify({
      customId: String(r.id),
      contractId: (r && r.contractId) || '',
      userName,
      userEmail,
      coinAmountStr: coinAmount,
      fundingMethod,
      planName: planName || ''
    })
  };
}

function parseQueueRowToRecord(item) {
  if (!item || !item.id) return null;
  let customId = item.id;
  let userName = item.user_name || 'Valterra Investor';
  let userEmail = item.user_email || '';
  let coinAmountStr = '';
  let contractId = null;
  let fundingMethod = item.network === 'Account Balance' ? 'balance' : 'crypto';
  let planName = item.plan_name || null;

  if (item.notes && typeof item.notes === 'string' && item.notes.startsWith('{')) {
    try {
      const parsed = JSON.parse(item.notes);
      if (parsed.customId) customId = parsed.customId;
      if (parsed.contractId) contractId = parsed.contractId;
      if (parsed.userName) userName = parsed.userName;
      if (parsed.userEmail) userEmail = parsed.userEmail;
      if (parsed.coinAmountStr) coinAmountStr = parsed.coinAmountStr;
      if (parsed.fundingMethod) fundingMethod = parsed.fundingMethod;
      if (!planName && parsed.planName) planName = parsed.planName;
    } catch (e) {}
  }

  const isWd = item.item_type === 'withdrawal' || String(customId).startsWith('WD');
  const status = normalizeQueueStatus(item.status);
  const amount = Number(item.amount) || 0;

  if (isWd) {
    return {
      kind: 'withdrawal',
      record: {
        id: customId,
        userId: item.user_id || 'CLIENT',
        userName,
        userEmail,
        coin: item.coin || 'USDT',
        coinAmount: coinAmountStr || item.coin_amount || `$${amount.toLocaleString()} USD`,
        usdAmount: amount,
        network: item.network || 'TRC-20',
        destAddress: item.dest_address || '',
        destination: item.dest_address || '',
        status,
        createdAt: item.created_at || null
      }
    };
  }

  return {
    kind: 'deposit',
    record: {
      id: customId,
      contractId: contractId || null,
      planName: planName || 'Investment Plan',
      userId: item.user_id || 'CLIENT',
      userName,
      userEmail,
      coin: item.coin || 'BTC',
      coinAmount: coinAmountStr || item.coin_amount || `$${amount.toLocaleString()} (${item.coin || 'BTC'})`,
      usdAmount: amount,
      network: item.network || 'Bitcoin Network',
      txHash: item.tx_hash || '',
      fundingMethod,
      status,
      createdAt: item.created_at || null
    }
  };
}

export async function upsertPendingQueueRows(cfg, rows, fetchImpl = fetch) {
  if (!cfg || !cfg.serviceKey || !Array.isArray(rows) || rows.length === 0) return;
  try {
    await fetchImpl(`${cfg.url}/rest/v1/pending_action_queue`, {
      method: 'POST',
      headers: serviceHeaders(cfg, { Prefer: 'resolution=merge-duplicates' }),
      body: JSON.stringify(rows)
    });
  } catch (e) {}
}

export async function deletePendingQueueRow(cfg, id, fetchImpl = fetch) {
  if (!cfg || !cfg.serviceKey || !id) return;
  try {
    await fetchImpl(
      `${cfg.url}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(id)}`,
      { method: 'DELETE', headers: serviceHeaders(cfg) }
    );
  } catch (e) {}
}

async function syncQueueTableFromOps(cfg, ops, results, fetchImpl) {
  const upserts = [];
  const deletes = [];
  ops.forEach((op, idx) => {
    if (!op || typeof op !== 'object') return;
    const res = Array.isArray(results) ? results[idx] : null;
    if (op.op === 'upsertDeposit' && res && res.id) {
      upserts.push(formatPendingQueueRow('deposit', res));
    } else if (op.op === 'upsertWithdrawal' && res && res.id) {
      upserts.push(formatPendingQueueRow('withdrawal', res));
    } else if (op.op === 'tombstone' && (op.category === 'deposit' || op.category === 'withdrawal') && op.id) {
      deletes.push(op.id);
    }
  });
  if (upserts.length > 0) await upsertPendingQueueRows(cfg, upserts, fetchImpl);
  for (const id of deletes) {
    await deletePendingQueueRow(cfg, id, fetchImpl);
  }
}

function collectPendingInvestmentsFromState(state, existingDeposits, deletedDepSet) {
  const out = [];
  const userInvs = state && state.userInvestments && typeof state.userInvestments === 'object'
    ? state.userInvestments
    : {};
  const ownersByInvId = new Map();
  const pendingContracts = new Map();

  Object.entries(userInvs).forEach(([ownerKey, list]) => {
    if (!Array.isArray(list)) return;
    list.forEach((inv) => {
      if (!inv || !inv.id) return;
      const info = ownersByInvId.get(inv.id) || { userId: '', userEmail: '' };
      if (ownerKey.includes('@')) info.userEmail = ownerKey;
      else if (ownerKey.length > 20) info.userId = ownerKey;
      else if (!info.userId) info.userId = ownerKey;
      ownersByInvId.set(inv.id, info);
      if (!pendingContracts.has(inv.id)) pendingContracts.set(inv.id, inv);
    });
  });

  const seenContractIds = new Set(existingDeposits.map((d) => d && d.contractId).filter(Boolean));
  const seenDepIds = new Set(existingDeposits.map((d) => d && d.id).filter(Boolean));

  pendingContracts.forEach((inv) => {
    const st = lower(inv.status);
    if (st !== 'pending approval' && st !== 'pending' && st !== 'pending verification') return;
    if (seenContractIds.has(inv.id)) return;

    const owner = ownersByInvId.get(inv.id) || { userId: '', userEmail: '' };
    const amt = Number(inv.amount) || 0;
    const matchedExisting = existingDeposits.some((d) =>
      d &&
      (
        (owner.userId && lower(d.userId) === lower(owner.userId)) ||
        (owner.userEmail && lower(d.userEmail) === lower(owner.userEmail))
      ) &&
      d.planName === inv.planName &&
      Number(d.usdAmount) === amt
    );
    if (matchedExisting) {
      seenContractIds.add(inv.id);
      return;
    }

    const synthId = `DEP-PLAN-${String(inv.id).replace(/[^A-Za-z0-9]/g, '')}`;
    if (seenDepIds.has(synthId) || deletedDepSet.has(synthId)) return;

    const coin = inv.coin || 'BTC';
    const synthDep = {
      id: synthId,
      contractId: inv.id,
      planName: inv.planName || 'Investment Plan',
      userId: owner.userId || '',
      userName: owner.userEmail ? owner.userEmail.split('@')[0] : 'Valterra Investor',
      userEmail: owner.userEmail || '',
      coin,
      coinAmount: `$${amt.toLocaleString()} (${coin})`,
      usdAmount: amt,
      network: inv.fundingMethod === 'balance' ? 'Account Balance' : coin,
      txHash: inv.txHash || '',
      status: 'Pending',
      fundingMethod: inv.fundingMethod || 'crypto'
    };
    seenContractIds.add(inv.id);
    seenDepIds.add(synthId);
    out.push(formatPendingQueueRow('deposit', synthDep));
  });

  return out;
}

/**
 * Return the unified pending action queue by merging pending_action_queue rows
 * with PLATFORM_STATE (authoritative for processed status & tombstones) and
 * any unqueued Pending Approval investment contracts.
 */
export async function getUnifiedPendingQueue(cfg, fetchImpl = fetch) {
  let tableRows = [];
  try {
    const qRes = await fetchImpl(
      `${cfg.url}/rest/v1/pending_action_queue?select=*&order=created_at.desc`,
      { headers: serviceHeaders(cfg) }
    );
    if (qRes.ok) {
      const parsed = await qRes.json().catch(() => []);
      if (Array.isArray(parsed)) tableRows = parsed;
    }
  } catch (e) {}

  let state = {};
  try {
    state = await readPlatformState(cfg, fetchImpl);
  } catch (e) {}

  const deletedDeps = new Set(Array.isArray(state.deletedDeposits) ? state.deletedDeposits : []);
  const deletedWds = new Set(Array.isArray(state.deletedWithdrawals) ? state.deletedWithdrawals : []);
  const stateDeps = getList(state, 'deposit').filter((d) => d && d.id && !deletedDeps.has(d.id));
  const stateWds = getList(state, 'withdrawal').filter((w) => w && w.id && !deletedWds.has(w.id));

  const byId = new Map();
  tableRows.forEach((row) => {
    if (!row || !row.id) return;
    const isWd = row.item_type === 'withdrawal' || String(row.id).startsWith('WD');
    if (isWd ? deletedWds.has(row.id) : deletedDeps.has(row.id)) return;
    byId.set(row.id, row);
  });

  const missingFromTable = [];
  const missingFromState = [];
  const stateDepIds = new Set(stateDeps.map((d) => d.id));
  const stateWdIds = new Set(stateWds.map((w) => w.id));

  tableRows.forEach((row) => {
    if (!row || !row.id) return;
    const isWd = row.item_type === 'withdrawal' || String(row.id).startsWith('WD');
    if (isWd ? deletedWds.has(row.id) : deletedDeps.has(row.id)) return;
    if (isWd ? !stateWdIds.has(row.id) : !stateDepIds.has(row.id)) {
      missingFromState.push(row);
    }
  });

  const mergeStateList = (kind, list) => {
    list.forEach((rec) => {
      const row = formatPendingQueueRow(kind, rec);
      const existing = byId.get(row.id);
      if (!existing) {
        byId.set(row.id, row);
        missingFromTable.push(row);
      } else {
        const stateStatus = normalizeQueueStatus(rec.status);
        const tableStatus = normalizeQueueStatus(existing.status);
        if (tableStatus === 'Pending' && stateStatus !== 'Pending') {
          const updated = Object.assign({}, existing, { status: stateStatus, settled_at: row.settled_at });
          byId.set(row.id, updated);
          missingFromTable.push(updated);
        } else if (!existing.notes && row.notes) {
          const updated = Object.assign({}, existing, { notes: row.notes });
          byId.set(row.id, updated);
          missingFromTable.push(updated);
        }
      }
    });
  };

  mergeStateList('deposit', stateDeps);
  mergeStateList('withdrawal', stateWds);

  const synthRows = collectPendingInvestmentsFromState(state, stateDeps, deletedDeps);
  synthRows.forEach((row) => {
    if (!byId.has(row.id)) {
      byId.set(row.id, row);
      missingFromTable.push(row);
      missingFromState.push(row);
    }
  });

  if (missingFromState.length > 0) {
    try {
      await mutatePlatformState(cfg, (s) => {
        missingFromState.forEach((row) => {
          const parsed = parseQueueRowToRecord(row);
          if (!parsed) return;
          const tList = tombstoneList(s, parsed.kind);
          if (tList.includes(parsed.record.id)) return;
          upsertRecord(s, parsed.kind, parsed.record, { id: 'admin', email: '', isAdmin: true });
        });
      }, fetchImpl);
    } catch (e) {}
  }

  if (missingFromTable.length > 0) {
    await upsertPendingQueueRows(cfg, missingFromTable, fetchImpl);
  }

  return Array.from(byId.values());
}

/** Upsert queue items to both pending_action_queue and PLATFORM_STATE. */
export async function syncUnifiedPendingQueue(cfg, items, caller, fetchImpl = fetch) {
  if (!Array.isArray(items) || items.length === 0) return;
  await upsertPendingQueueRows(cfg, items, fetchImpl);
  try {
    await mutatePlatformState(cfg, (s) => {
      items.forEach((item) => {
        const parsed = parseQueueRowToRecord(item);
        if (!parsed) return;
        const tList = tombstoneList(s, parsed.kind);
        if (tList.includes(parsed.record.id)) return;
        upsertRecord(s, parsed.kind, parsed.record, caller || { id: 'admin', email: '', isAdmin: true });
      });
    }, fetchImpl);
  } catch (e) {}
}

const isPendingContract = (inv) => {
  const st = lower(inv && inv.status);
  return st === 'pending approval' || st === 'pending' || st === 'pending verification';
};

/** Remove all Pending items from both pending_action_queue and PLATFORM_STATE. */
export async function resetUnifiedPendingQueue(cfg, fetchImpl = fetch) {
  try {
    await fetchImpl(
      `${cfg.url}/rest/v1/pending_action_queue?status=eq.Pending`,
      { method: 'DELETE', headers: serviceHeaders(cfg) }
    );
  } catch (e) {}
  try {
    await mutatePlatformState(cfg, (current) => {
      const isNotPending = (r) => r && lower(r.status) !== 'pending';
      if (Array.isArray(current.platformDeposits)) current.platformDeposits = current.platformDeposits.filter(isNotPending);
      if (Array.isArray(current.pendingDeposits)) current.pendingDeposits = current.pendingDeposits.filter(isNotPending);
      if (Array.isArray(current.platformWithdrawals)) current.platformWithdrawals = current.platformWithdrawals.filter(isNotPending);
      if (Array.isArray(current.pendingWithdrawals)) current.pendingWithdrawals = current.pendingWithdrawals.filter(isNotPending);
      if (current.userInvestments && typeof current.userInvestments === 'object') {
        Object.keys(current.userInvestments).forEach((k) => {
          if (Array.isArray(current.userInvestments[k])) {
            current.userInvestments[k] = current.userInvestments[k].filter((inv) => inv && !isPendingContract(inv));
          }
        });
      }
    }, fetchImpl);
  } catch (e) {}
}

/** Delete and tombstone a queue item across pending_action_queue, withdrawals, and PLATFORM_STATE. */
export async function deleteUnifiedQueueItem(cfg, targetId, caller, fetchImpl = fetch) {
  if (!targetId) return;
  await deletePendingQueueRow(cfg, targetId, fetchImpl);
  if (String(targetId).startsWith('WD')) {
    try {
      await fetchImpl(
        `${cfg.url}/rest/v1/withdrawals?withdrawal_ref=eq.${encodeURIComponent(targetId)}`,
        { method: 'DELETE', headers: serviceHeaders(cfg) }
      );
    } catch (e) {}
  }
  try {
    await mutatePlatformState(cfg, (current) => {
      const adminCaller = caller || { id: 'admin', email: '', isAdmin: true };
      const inWd = getList(current, 'withdrawal').some((w) => w && w.id === targetId);
      const targetDep = getList(current, 'deposit').find((d) => d && d.id === targetId) || null;
      const inDep = Boolean(targetDep);
      if (inWd || String(targetId).startsWith('WD')) {
        applyOperation(current, { op: 'tombstone', category: 'withdrawal', id: targetId }, adminCaller);
      }
      if (inDep || !String(targetId).startsWith('WD')) {
        applyOperation(current, { op: 'tombstone', category: 'deposit', id: targetId }, adminCaller);
      }
    }, fetchImpl);
  } catch (e) {}
}

/**
 * Permanently purge an investor's Auth account, profile, cascading ledger rows,
 * pending_action_queue items, and PLATFORM_STATE entries + tombstones.
 */
export async function purgeUserEverywhere(cfg, { id, email }, caller, fetchImpl = fetch) {
  const cleanId = id ? String(id).trim() : '';
  let cleanEmail = email ? lower(email) : '';
  let resolvedUserId = cleanId.length > 20 ? cleanId : '';

  if ((!resolvedUserId || !cleanEmail) && (cleanEmail || resolvedUserId)) {
    try {
      const filter = resolvedUserId
        ? `id=eq.${encodeURIComponent(resolvedUserId)}`
        : `email=ilike.${encodeURIComponent(cleanEmail)}`;
      const pRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?${filter}&select=id,email`, {
        headers: serviceHeaders(cfg)
      });
      if (pRes.ok) {
        const rows = await pRes.json().catch(() => []);
        if (Array.isArray(rows) && rows[0]) {
          if (!resolvedUserId && rows[0].id) resolvedUserId = String(rows[0].id);
          if (!cleanEmail && rows[0].email) cleanEmail = lower(rows[0].email);
        }
      }
    } catch (e) {}
  }

  if (!resolvedUserId && cleanEmail) {
    try {
      const aRes = await fetchImpl(`${cfg.url}/auth/v1/admin/users?per_page=1000`, {
        headers: serviceHeaders(cfg)
      });
      if (aRes.ok) {
        const aData = await aRes.json().catch(() => null);
        const hit = Array.isArray(aData?.users)
          ? aData.users.find((u) => lower(u?.email) === cleanEmail)
          : null;
        if (hit && hit.id) resolvedUserId = String(hit.id);
      }
    } catch (e) {}
  }

  const deletions = [];
  if (resolvedUserId) {
    deletions.push(
      fetchImpl(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(resolvedUserId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/pending_action_queue?user_id=eq.${encodeURIComponent(resolvedUserId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/deposits?user_id=eq.${encodeURIComponent(resolvedUserId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/investments?user_id=eq.${encodeURIComponent(resolvedUserId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/withdrawals?user_id=eq.${encodeURIComponent(resolvedUserId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/transactions?user_id=eq.${encodeURIComponent(resolvedUserId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(resolvedUserId)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {})
    );
  }
  if (cleanEmail) {
    deletions.push(
      fetchImpl(`${cfg.url}/rest/v1/pending_action_queue?user_email=ilike.${encodeURIComponent(cleanEmail)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/withdrawals?user_email=ilike.${encodeURIComponent(cleanEmail)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {}),
      fetchImpl(`${cfg.url}/rest/v1/profiles?email=ilike.${encodeURIComponent(cleanEmail)}`, {
        method: 'DELETE',
        headers: serviceHeaders(cfg)
      }).catch(() => {})
    );
  }
  await Promise.all(deletions);

  try {
    const adminCaller = caller || { id: 'admin', email: '', isAdmin: true };
    await mutatePlatformState(cfg, (current) => {
      applyOperation(
        current,
        { op: 'tombstone', category: 'user', id: resolvedUserId || cleanId, email: cleanEmail },
        adminCaller
      );
      if (cleanId && resolvedUserId && cleanId !== resolvedUserId) {
        applyOperation(
          current,
          { op: 'tombstone', category: 'user', id: cleanId, email: cleanEmail },
          adminCaller
        );
      }
    }, fetchImpl);
  } catch (e) {}

  return { deletedId: resolvedUserId || cleanId || null, deletedEmail: cleanEmail || null };
}

// --------------------------------------------------------------------------
// /api/platform-state request handler (host independent)
// --------------------------------------------------------------------------

/**
 * Recover contracts that exist in public.investments but are missing from the
 * PLATFORM_STATE blob. The blob is the only thing the dashboards read, so a
 * failed mirror used to make a settled contract invisible forever. This makes
 * the table the durable record and the blob a cache.
 */
async function hydrateContractsFromTable(cfg, state, caller, fetchImpl) {
  if (!state || typeof state !== 'object') return;
  const filter = caller.isAdmin ? '' : `&user_id=eq.${encodeURIComponent(caller.id)}`;
  let rows = [];
  try {
    const res = await fetchImpl(
      `${cfg.url}/rest/v1/investments?select=*${filter}&order=started_at.desc&limit=1000`,
      { headers: serviceHeaders(cfg) }
    );
    if (!res.ok) return;
    const data = await res.json();
    rows = Array.isArray(data) ? data : [];
  } catch (e) {
    return;
  }
  if (rows.length === 0) return;

  if (!state.userInvestments || typeof state.userInvestments !== 'object') state.userInvestments = {};

  const byOwner = new Map();
  rows.forEach((row) => {
    if (!row || !row.user_id) return;
    if (!byOwner.has(row.user_id)) byOwner.set(row.user_id, []);
    byOwner.get(row.user_id).push(row);
  });

  byOwner.forEach((ownerRows, ownerId) => {
    const keys = [String(ownerId), String(ownerId).toLowerCase()];
    const cur = readKeyed(state.userInvestments, ownerId, '');
    const existing = Array.isArray(cur) ? cur.slice() : [];
    const seen = new Set();
    existing.forEach((inv) => {
      if (!inv) return;
      if (inv.id) seen.add(String(inv.id));
      if (inv.txHash) seen.add(String(inv.txHash));
    });
    let added = false;
    ownerRows.forEach((row) => {
      const ref = row.contract_ref || row.tx_hash || String(row.id);
      if (!ref || seen.has(String(ref))) return;
      if (row.tx_hash && seen.has(String(row.tx_hash))) return;
      const startedMs = Date.parse(row.started_at || row.created_at || '') || Date.now();
      const st = String(row.status || '').toLowerCase();
      existing.push({
        id: String(ref),
        planName: row.plan_name || 'Investment Plan',
        amount: Number(row.amount ?? row.deposit_amount) || 0,
        dailyRate: Number(row.daily_rate ?? row.daily_profit_rate) || 0.10,
        dailyProfit: Number(row.daily_profit) || 0,
        startDate: new Date(startedMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        startTimestamp: startedMs,
        status: st === 'active' ? 'Active' : (st === 'pending' ? 'Pending Approval' : (row.status || 'Active')),
        accruedProfit: Number(row.accrued_profit) || 0,
        totalEarned: Number(row.accrued_profit) || 0,
        fundingMethod: row.funding_method || 'crypto',
        txHash: row.tx_hash || ''
      });
      seen.add(String(ref));
      added = true;
    });
    if (added) keys.forEach((k) => { state.userInvestments[k] = existing; });
  });
}

export async function handlePlatformState({ method, authorization, body, env, fetchImpl = fetch }) {
  try {
    const m = String(method || '').toUpperCase();
    if (m !== 'GET' && m !== 'POST') throw new HttpError(405, 'Method not allowed');

    const cfg = getServerConfig(env);
    const caller = requireCaller(await getCaller(cfg, authorization, fetchImpl));

    if (m === 'GET') {
      const state = await readPlatformState(cfg, fetchImpl);
      await hydrateContractsFromTable(cfg, state, caller, fetchImpl);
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
    await syncQueueTableFromOps(cfg, ops, result, fetchImpl);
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
 * Fetch all profiles for the Admin Console and reconcile any Supabase Auth
 * email-confirmed accounts whose public.profiles row is still marked pending.
 */
export async function listAdminUsersWithAuthSync(cfg, fetchImpl = fetch) {
  const sbRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?select=*&order=created_at.desc`, {
    headers: serviceHeaders(cfg)
  });
  if (!sbRes.ok) {
    throw new HttpError(sbRes.status, await sbRes.text());
  }
  const profiles = await sbRes.json();
  if (!Array.isArray(profiles) || profiles.length === 0) {
    return Array.isArray(profiles) ? profiles : [];
  }

  const authById = new Map();
  try {
    const authRes = await fetchImpl(`${cfg.url}/auth/v1/admin/users?per_page=1000`, {
      headers: serviceHeaders(cfg)
    });
    if (authRes.ok) {
      const authData = await authRes.json().catch(() => null);
      const authUsers = Array.isArray(authData?.users) ? authData.users : [];
      authUsers.forEach((u) => {
        if (u && u.id) authById.set(u.id, u);
      });
    }
  } catch (e) {}

  const toHeal = [];
  for (const p of profiles) {
    if (!p || p.is_admin === true) continue;
    const authUser = authById.get(p.id);
    const meta = (authUser && authUser.user_metadata) || {};
    const manualPending = meta.manual_verification_override === 'pending';
    const bypassPending = meta.email_confirm_bypassed === true;
    const confirmedByLink = meta.email_link_verified === true;
    const confirmedByProvider = Boolean(
      authUser &&
      (authUser.email_confirmed_at || authUser.confirmed_at) &&
      !bypassPending &&
      !manualPending
    );
    const shouldBeVerified = Boolean((confirmedByLink && !manualPending) || confirmedByProvider);

    const statusLower = String(p.status || '').trim().toLowerCase();
    const isAlreadyVerified = p.is_verified === true && String(p.verification_status || '').toLowerCase() !== 'pending';
    const needsStatusActive = isAlreadyVerified && ['pending', 'pending review', ''].includes(statusLower);
    const needsVerifyHeal = shouldBeVerified && (
      p.is_verified !== true ||
      String(p.verification_status || '').toLowerCase() === 'pending' ||
      ['pending', 'pending review', ''].includes(statusLower)
    );

    if (needsVerifyHeal || needsStatusActive) {
      p.is_verified = true;
      p.verification_status = 'verified';
      const patch = {
        is_verified: true,
        verification_status: 'verified',
        updated_at: new Date().toISOString()
      };
      if (['', 'pending', 'pending review'].includes(statusLower)) {
        p.status = 'active';
        patch.status = 'active';
      }
      toHeal.push({ id: p.id, email: p.email || authUser?.email || '', patch });
    }
  }

  if (toHeal.length > 0) {
    await Promise.all(
      toHeal.map((item) =>
        fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(item.id)}`, {
          method: 'PATCH',
          headers: serviceHeaders(cfg),
          body: JSON.stringify(item.patch)
        }).catch(() => {})
      )
    );
    try {
      await mutatePlatformState(
        cfg,
        (current) => {
          if (!current.userVerifications || typeof current.userVerifications !== 'object') {
            current.userVerifications = {};
          }
          for (const item of toHeal) {
            if (item.id) {
              current.userVerifications[item.id] = true;
              current.userVerifications[String(item.id).toLowerCase()] = true;
            }
            if (item.email) {
              current.userVerifications[String(item.email).trim().toLowerCase()] = true;
            }
          }
        },
        fetchImpl
      );
    } catch (e) {}
  }

  return profiles;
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
