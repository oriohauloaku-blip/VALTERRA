// Pure platform-state operations (no I/O). Extracted from the original core.js.
import { HttpError, requireAdmin } from '../lib/http.js';

export function nextVersion(previous) {
  let now = Date.now();
  const prev = Date.parse(previous || '');
  if (!Number.isNaN(prev) && now <= prev) now = prev + 1;
  return new Date(now).toISOString();
}

export const LISTS = {
  deposit: ['platformDeposits', 'pendingDeposits'],
  withdrawal: ['platformWithdrawals', 'pendingWithdrawals']
};
export const TOMBSTONES = {
  user: 'deletedUsers',
  deposit: 'deletedDeposits',
  withdrawal: 'deletedWithdrawals'
};

export const lower = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

// Largest single record accepted into the platform state blob.
export const MAX_RECORD_BYTES = 64 * 1024;
// Per-user caps so one account cannot bloat the shared state blob.
export const MAX_INVESTMENTS = 200;
export const MAX_TRANSACTIONS_PER_USER = 500;

export function assertSize(value, label) {
  const size = JSON.stringify(value === undefined ? null : value).length;
  if (size > MAX_RECORD_BYTES * 8) throw new HttpError(413, `${label} is too large`);
}

export function assertRecord(rec, label) {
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

export function ownsRecord(caller, rec) {
  if (!rec) return false;
  if (rec.userId && rec.userId === caller.id) return true;
  return Boolean(caller.email && lower(rec.userEmail) === caller.email);
}

export function getList(state, kind) {
  const [primary, secondary] = LISTS[kind];
  if (Array.isArray(state[primary])) return state[primary];
  if (Array.isArray(state[secondary])) return state[secondary];
  return [];
}

export function setList(state, kind, list) {
  const [primary, secondary] = LISTS[kind];
  state[primary] = list;
  state[secondary] = list;
}

export function tombstoneList(state, category) {
  const key = TOMBSTONES[category];
  if (!Array.isArray(state[key])) state[key] = [];
  return state[key];
}

export function upsertRecord(state, kind, incoming, caller) {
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

export function resolveUserKeys(op, caller) {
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

export function writeKeyed(map, { userId, email }, value) {
  if (userId) {
    map[userId] = value;
    map[userId.toLowerCase()] = value;
  }
  if (email) { map[email] = value; try { map[String(email).trim().toLowerCase()] = value; } catch (_e) {} }
}

export function readKeyed(map, userId, email) {
  if (!map || typeof map !== 'object') return undefined;
  if (userId && map[userId] !== undefined) return map[userId];
  if (userId && map[userId.toLowerCase()] !== undefined) return map[userId.toLowerCase()];
  if (email && map[email] !== undefined) return map[email]; if (email && map[String(email).trim().toLowerCase()] !== undefined) return map[String(email).trim().toLowerCase()];
  return undefined;
}

export function stripKeyedOwner(map, ownerKeys) {
  if (!map || typeof map !== 'object') return;
  for (const k of Object.keys(map)) {
    if (ownerKeys.has(k) || ownerKeys.has(lower(k))) {
      delete map[k];
    }
  }
}

export function purgePendingContracts(state, contractId, synthId) {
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

export function txKey(tx) {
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
export function viewFor(state, caller, authoritativeVerified) {
  if (caller.isAdmin) return { role: 'admin', state };

  const own = (r) => ownsRecord(caller, r);
  const investments = readKeyed(state.userInvestments, caller.id, caller.email);
  const blobVerified = readKeyed(state.userVerifications, caller.id, caller.email);
  // The users table is authoritative: a verified row always wins over a stale
  // `false` left in this blob by init_pending (token-confirm historically only
  // updated users). The blob can still report an admin-set verification for a
  // row the table has not caught up with, and it is also how a manual admin
  // unverification is surfaced when the table row has no verified flag at all.
  const verified = authoritativeVerified === true
    ? true
    : (authoritativeVerified === false && blobVerified !== true ? false : blobVerified);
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

export function parseQueueRowToRecord(item) {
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


export function collectPendingInvestmentsFromState(state, existingDeposits, deletedDepSet) {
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
