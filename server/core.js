// Shared server-side logic for the Next.js App Router (`app/api/`) handlers.
//
// Storage is plain PostgreSQL (see server/store.js). Authentication is a
// Valterra session token (see lib/auth.js); the caller's admin flag is read
// from the users table, so a client can never influence it.

import { HttpError, requireCaller, requireAdmin, pick } from '../lib/http.js';
import { getSessionUser, resolveCallerByEmail } from '../lib/auth.js';
import { getNeonSessionUser } from '../lib/neon-auth.js';
import { db as defaultDb } from '../lib/db.js';
import {
  applyOperation,
  viewFor,
  normalizeQueueStatus,
  formatPendingQueueRow,
  parseQueueRowToRecord,
  collectPendingInvestmentsFromState,
  getList,
  tombstoneList,
  upsertRecord,
  readKeyed,
  lower
} from './state.js';
import {
  getUserById,
  getUserByEmail,
  listUsers,
  updateUser,
  deleteUser,
  readPlatformState as storeReadPlatformState,
  mutatePlatformState as storeMutatePlatformState,
  upsertPendingQueueRows as storeUpsertPendingQueueRows,
  deletePendingQueueRow as storeDeletePendingQueueRow,
  listPendingQueue,
  deletePendingQueueByStatus,
  deletePendingQueueByUser,
  listInvestments,
  deleteInvestmentsByUser,
  deleteTransactionsByUser,
  deleteDepositsByUser,
  deleteWithdrawalsByUser,
  deleteWithdrawalByRef
} from './store.js';

export { HttpError, requireCaller, requireAdmin };
export { applyOperation, viewFor, formatPendingQueueRow };

// --------------------------------------------------------------------------
// Configuration
// --------------------------------------------------------------------------

export function getServerConfig(env = {}, db = null) {
  return { db: db || defaultDb };
}

// --------------------------------------------------------------------------
// Caller authentication
// --------------------------------------------------------------------------

/**
 * Resolve the caller from an `Authorization: Bearer <session token>` header.
 * Returns null when the header is missing or the session is not valid.
 */
export async function getCaller(db, authorizationHeader, request = null) {
  // Neon Auth cookie session first (browser client signs in there), linked
  // to the app user by email; legacy bearer token as fallback.
  if (request) {
    const neonUser = await getNeonSessionUser(request).catch(() => null);
    if (neonUser?.email) {
      const linked = await resolveCallerByEmail(db, neonUser).catch(() => null);
      if (linked) return linked;
    }
  }
  const match = /^Bearer\s+(.+)$/i.exec(String(authorizationHeader || '').trim());
  if (!match) return null;
  const token = match[1].trim();
  if (!token || token === 'cookie-session') return null;
  return getSessionUser(db, token);
}

// --------------------------------------------------------------------------
// /api/admin-users access rules
// --------------------------------------------------------------------------

const SELF_EDITABLE_PROFILE_FIELDS = ['full_name', 'phone', 'balance', 'selected_plan', 'tier'];
const PUBLIC_SIGNUP_FIELDS = ['email', 'password', 'full_name', 'phone', 'selected_plan'];

const ADMIN_ONLY_POST_ACTIONS = new Set([
  'get_platform_state',
  'sync_platform_state',
  'approve_deposit',
  'reject_deposit',
  'approve_withdrawal',
  'get_pending_queue',
  'sync_pending_queue',
  'reset_pending_queue',
  'delete_pending_queue_item',
  'set_password'
]);

/**
 * Decide whether a request to /api/admin-users may proceed, and return the
 * (possibly reduced) body the handler should see.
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
// PLATFORM_STATE storage
// --------------------------------------------------------------------------

export async function readPlatformState(db) {
  return storeReadPlatformState(db);
}

export async function mutatePlatformState(db, mutator) {
  return storeMutatePlatformState(db, mutator);
}

// --------------------------------------------------------------------------
// Pending action queue storage
// --------------------------------------------------------------------------

export async function upsertPendingQueueRows(db, rows) {
  return storeUpsertPendingQueueRows(db, rows);
}

export async function deletePendingQueueRow(db, id) {
  return storeDeletePendingQueueRow(db, id);
}

async function syncQueueTableFromOps(db, ops, results) {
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
  if (upserts.length > 0) await upsertPendingQueueRows(db, upserts);
  for (const id of deletes) {
    await deletePendingQueueRow(db, id);
  }
}

/**
 * Return the unified pending action queue by merging pending_action_queue rows
 * with PLATFORM_STATE (authoritative for processed status & tombstones) and
 * any unqueued Pending Approval investment contracts.
 */
export async function getUnifiedPendingQueue(db) {
  let tableRows = [];
  try {
    tableRows = await listPendingQueue(db);
  } catch (e) {}

  let state = {};
  try {
    state = await readPlatformState(db);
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
      await mutatePlatformState(db, (s) => {
        missingFromState.forEach((row) => {
          const parsed = parseQueueRowToRecord(row);
          if (!parsed) return;
          const tList = tombstoneList(s, parsed.kind);
          if (tList.includes(parsed.record.id)) return;
          upsertRecord(s, parsed.kind, parsed.record, { id: 'admin', email: '', isAdmin: true });
        });
      });
    } catch (e) {}
  }

  if (missingFromTable.length > 0) {
    await upsertPendingQueueRows(db, missingFromTable);
  }

  return Array.from(byId.values());
}

/** Upsert queue items to both pending_action_queue and PLATFORM_STATE. */
export async function syncUnifiedPendingQueue(db, items, caller) {
  if (!Array.isArray(items) || items.length === 0) return;
  await upsertPendingQueueRows(db, items);
  try {
    await mutatePlatformState(db, (s) => {
      items.forEach((item) => {
        const parsed = parseQueueRowToRecord(item);
        if (!parsed) return;
        const tList = tombstoneList(s, parsed.kind);
        if (tList.includes(parsed.record.id)) return;
        upsertRecord(s, parsed.kind, parsed.record, caller || { id: 'admin', email: '', isAdmin: true });
      });
    });
  } catch (e) {}
}

const isPendingContract = (inv) => {
  const st = lower(inv && inv.status);
  return st === 'pending approval' || st === 'pending' || st === 'pending verification';
};

/** Remove all Pending items from both pending_action_queue and PLATFORM_STATE. */
export async function resetUnifiedPendingQueue(db) {
  try {
    await deletePendingQueueByStatus(db, 'Pending');
  } catch (e) {}
  try {
    await mutatePlatformState(db, (current) => {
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
    });
  } catch (e) {}
}

/** Delete and tombstone a queue item across pending_action_queue, withdrawals, and PLATFORM_STATE. */
export async function deleteUnifiedQueueItem(db, targetId, caller) {
  if (!targetId) return;
  await deletePendingQueueRow(db, targetId);
  if (String(targetId).startsWith('WD')) {
    try {
      await deleteWithdrawalByRef(db, targetId);
    } catch (e) {}
  }
  try {
    await mutatePlatformState(db, (current) => {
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
    });
  } catch (e) {}
}

/**
 * Permanently purge an investor's account, cascading ledger rows, queue items,
 * and PLATFORM_STATE entries + tombstones.
 */
export async function purgeUserEverywhere(db, { id, email }, caller) {
  const cleanId = id ? String(id).trim() : '';
  let cleanEmail = email ? lower(email) : '';
  let resolvedUserId = cleanId.length > 20 ? cleanId : '';

  if ((!resolvedUserId || !cleanEmail) && (cleanEmail || resolvedUserId)) {
    try {
      const found = resolvedUserId
        ? await getUserById(db, resolvedUserId)
        : await getUserByEmail(db, cleanEmail);
      if (found) {
        if (!resolvedUserId && found.id) resolvedUserId = String(found.id);
        if (!cleanEmail && found.email) cleanEmail = lower(found.email);
      }
    } catch (e) {}
  }

  if (resolvedUserId) {
    await Promise.all([
      deletePendingQueueByUser(db, resolvedUserId, null).catch(() => {}),
      deleteDepositsByUser(db, resolvedUserId).catch(() => {}),
      deleteInvestmentsByUser(db, resolvedUserId).catch(() => {}),
      deleteWithdrawalsByUser(db, resolvedUserId).catch(() => {}),
      deleteTransactionsByUser(db, resolvedUserId).catch(() => {})
    ]);
    await deleteUser(db, resolvedUserId).catch(() => {});
  }
  if (cleanEmail) {
    await deletePendingQueueByUser(db, null, cleanEmail).catch(() => {});
  }

  try {
    const adminCaller = caller || { id: 'admin', email: '', isAdmin: true };
    await mutatePlatformState(db, (current) => {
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
    });
  } catch (e) {}

  return { deletedId: resolvedUserId || cleanId || null, deletedEmail: cleanEmail || null };
}

// --------------------------------------------------------------------------
// /api/platform-state request handler
// --------------------------------------------------------------------------

/**
 * Recover contracts that exist in public.investments but are missing from the
 * PLATFORM_STATE blob. The blob is the only thing the dashboards read, so a
 * failed mirror used to make a settled contract invisible forever.
 */
async function hydrateContractsFromTable(db, state, caller) {
  if (!state || typeof state !== 'object') return;
  let rows = [];
  try {
    rows = await listInvestments(db, caller.isAdmin ? null : caller.id);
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

export async function handlePlatformState({ method, authorization, body, env, db = null, request = null }) {
  try {
    const m = String(method || '').toUpperCase();
    if (m !== 'GET' && m !== 'POST') throw new HttpError(405, 'Method not allowed');

    const cfg = getServerConfig(env, db);
    const caller = requireCaller(await getCaller(cfg.db, authorization, request));

    if (m === 'GET') {
      const state = await readPlatformState(cfg.db);
      await hydrateContractsFromTable(cfg.db, state, caller);
      // Authoritative verification flag from users: heals blob entries left
      // `false` by init_pending after a token confirm (see verify-email route).
      let authoritativeVerified;
      try {
        const row = caller.isAdmin ? null : await getUserById(cfg.db, caller.id).catch(() => null);
        if (row) authoritativeVerified = row.is_verified === true;
      } catch (e) {}
      return { status: 200, body: Object.assign({ success: true }, viewFor(state, caller, authoritativeVerified)) };
    }

    const data = body && typeof body === 'object' ? body : {};
    const ops = Array.isArray(data.ops) ? data.ops : [data];
    if (ops.length === 0 || ops.length > 50) throw new HttpError(400, 'Send between 1 and 50 operations');

    const { state, result } = await mutatePlatformState(
      cfg.db,
      (s) => ops.map((op) => applyOperation(s, op, caller))
    );
    await syncQueueTableFromOps(cfg.db, ops, result);
    let authoritativeVerified;
    try {
      const row = caller.isAdmin ? null : await getUserById(cfg.db, caller.id).catch(() => null);
      if (row) authoritativeVerified = row.is_verified === true;
    } catch (e) {}
    return {
      status: 200,
      body: Object.assign({ success: true, results: result }, viewFor(state, caller, authoritativeVerified))
    };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return { status, body: { success: false, error: err.message || 'Internal error' } };
  }
}

/**
 * Fetch all users for the Admin Console. Verification is authoritative in the
 * users table now, so this only heals a verified user whose status is still
 * pending.
 */
export async function listAdminUsersWithAuthSync(db) {
  const users = await listUsers(db);
  const toHeal = [];
  for (const u of users) {
    if (!u || u.is_admin === true) continue;
    const statusLower = String(u.status || '').trim().toLowerCase();
    if (u.is_verified === true && ['pending', 'pending review', ''].includes(statusLower)) {
      u.status = 'active';
      toHeal.push(u.id);
    }
  }
  if (toHeal.length > 0) {
    await Promise.all(toHeal.map((id) => updateUser(db, id, { status: 'active' }).catch(() => {})));
  }
  return users;
}

/**
 * Gate in front of the /api/admin-users handlers.
 * Returns { ok: true, body, caller, db } to continue, or { ok: false, status, body }.
 */
export async function guardAdminUsers({ method, authorization, body, env, db = null, request = null }) {
  try {
    const cfg = getServerConfig(env, db);
    const caller = await getCaller(cfg.db, authorization, request);
    const allowedBody = authorizeAdminUsersRequest(method, body, caller);
    return { ok: true, body: allowedBody, caller, db: cfg.db };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return { ok: false, status, body: { success: false, error: err.message || 'Internal error' } };
  }
}

/** Gate for admin-only endpoints such as /api/update-wallet. */
export async function guardAdminOnly({ authorization, env, db = null, request = null }) {
  try {
    const cfg = getServerConfig(env, db);
    requireAdmin(await getCaller(cfg.db, authorization, request));
    return { ok: true, db: cfg.db };
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return { ok: false, status, body: { success: false, error: err.message || 'Internal error' } };
  }
}
