// Shared handler for /api/admin-users across Next.js App Router and Cloudflare
// Pages Functions. Uses guardAdminUsers() in server/core.js to enforce
// authentication and RBAC before executing.

import { hashPassword } from '../lib/auth.js';
import {
  guardAdminUsers,
  getServerConfig,
  mutatePlatformState,
  listAdminUsersWithAuthSync,
  purgeUserEverywhere,
  getUnifiedPendingQueue,
  syncUnifiedPendingQueue,
  resetUnifiedPendingQueue,
  deleteUnifiedQueueItem
} from './core.js';
import { resolvePlan, isSamePlan } from '../lib/plans.js';
import { reRateLiveContracts, pauseLiveContracts, resumeLiveContracts } from './contracts.js';
import {
  getUserById,
  getUserByEmail,
  createUser,
  updateUser,
  upsertInvestment,
  insertTransaction,
  updatePendingQueueStatus,
 claimPendingQueueRow,
 releasePendingQueueRow
} from './store.js';

function randomReferralCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

async function patchProfile(db, body, callerIsCreate = false) {
  const {
    id,
    email,
    full_name,
    phone,
    balance,
    liquid_usd,
    profit_val,
    gold_balance_grams,
    selected_plan,
    tier,
    status,
    is_verified,
    verification_status
  } = body || {};

  if (!id) {
    return { status: 400, body: { success: false, error: 'User ID is required' } };
  }

  if (is_verified !== undefined) {
    try {
      await mutatePlatformState(db, (current) => {
        if (!current.userVerifications || typeof current.userVerifications !== 'object') {
          current.userVerifications = {};
        }
        if (id) {
          current.userVerifications[id] = Boolean(is_verified);
          current.userVerifications[String(id).toLowerCase()] = Boolean(is_verified);
        }
        if (email) {
          current.userVerifications[String(email).trim().toLowerCase()] = Boolean(is_verified);
        }
      });
    } catch (vErr) {
      console.warn('Sync verification notice:', vErr);
    }
  }

  const patch = {};
  if (full_name !== undefined) patch.full_name = full_name;
  if (phone !== undefined) patch.phone = phone;
  if (balance !== undefined) patch.balance = Number(balance);
  if (liquid_usd !== undefined) patch.liquid_usd = Number(liquid_usd);
  if (profit_val !== undefined) patch.profit_val = Number(profit_val);
  if (gold_balance_grams !== undefined) patch.gold_balance_grams = Number(gold_balance_grams);
  if (selected_plan !== undefined) patch.selected_plan = selected_plan;
  if (tier !== undefined) patch.tier = tier;
  if (is_verified !== undefined) patch.is_verified = Boolean(is_verified);
  if (verification_status !== undefined) patch.verification_status = verification_status;
  if (status !== undefined) {
    patch.status = String(status).toLowerCase();
  } else if (is_verified !== undefined) {
    patch.status = is_verified ? 'active' : 'pending';
  }

  const before = await getUserById(db, id).catch(() => null);
  const updatedUser = await updateUser(db, id, patch);
  if (!updatedUser) {
    return { status: 404, body: { success: false, error: 'User not found' } };
  }

  // A plan change made from the admin console is a migration too: the account
  // and the contracts it earns on must name the same plan, or the dashboard
  // keeps showing the old plan while the account is already on the new one.
  const beforePlan = before ? (before.selected_plan || before.tier) : null;
  const afterPlan = updatedUser.selected_plan || updatedUser.tier;
  if (before && afterPlan && !isSamePlan(beforePlan, afterPlan)) {
    const plan = resolvePlan(afterPlan);
    if (plan) {
      await reRateLiveContracts({ db, userId: id, email: updatedUser.email || email, plan });
    }
  }

  // Suspension pauses the investment: no yield accrues while the account is
  // restricted. Resuming shifts the contract clock forward by the paused time.
  const beforeStatus = String((before && before.status) || '').toLowerCase();
  const afterStatus = String(updatedUser.status || '').toLowerCase();
  if (beforeStatus !== afterStatus) {
    if (afterStatus === 'suspended') {
      await pauseLiveContracts({ db, userId: id, email: updatedUser.email || email });
    } else if (beforeStatus === 'suspended') {
      await resumeLiveContracts({ db, userId: id, email: updatedUser.email || email });
    }
  }
  if (is_verified !== undefined) {
    updatedUser.is_verified = Boolean(is_verified);
    updatedUser.verification_status = verification_status || (is_verified ? 'verified' : 'pending');
  }
  return { status: 200, body: { success: true, user: updatedUser } };
}

async function createUserAccount(db, body) {
  const { email, full_name, phone, tier, selected_plan, balance, password, status, is_verified, verification_status } = body || {};
  if (!email) {
    return { status: 400, body: { success: false, error: 'Email is required to create an account' } };
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const existing = await getUserByEmail(db, cleanEmail);
  if (existing) {
    return { status: 409, body: { success: false, error: 'An account with this email address already exists. Please log in.' } };
  }

  const planName = tier || selected_plan || 'Standard Investor';
  const userPass = password || 'ValterraInvestor2026!';
  const isVerBool = is_verified === true;
  const verStatusStr = verification_status || (isVerBool ? 'verified' : 'pending');

  let user;
  try {
    user = await createUser(db, {
      email: cleanEmail,
      password_hash: await hashPassword(userPass),
      full_name: full_name || cleanEmail.split('@')[0],
      phone: phone || '',
      selected_plan: planName,
      tier: planName,
      referral_code: randomReferralCode(),
      is_verified: isVerBool,
      verification_status: verStatusStr,
      status: status ? String(status).toLowerCase() : (isVerBool ? 'active' : 'pending')
    });
  } catch (err) {
    return { status: 500, body: { success: false, error: err.message || 'Could not create the account' } };
  }

  if (balance !== undefined) {
    user = await updateUser(db, user.id, { balance: Number(balance) });
  }

  return { status: 201, body: { success: true, user } };
}

async function approveDepositAction(db, body) {
  const {
    depositId, userId, userEmail, amount, planName, dailyRate, dailyProfit,
    txHash, coin, fundingMethod, isPlan, contractId, txid, txType, txDate, txAsset
  } = body || {};

  const amt = Number(amount) || 0;
  if (!userId || !amt) {
    return { status: 400, body: { success: false, error: 'userId and amount are required to settle a deposit' } };
  }

  const curr = await getUserById(db, userId);
  if (!curr) {
    return { status: 404, body: { success: false, error: 'Investor profile not found' } };
  }
  if (curr.status === 'suspended') {
    return { status: 403, body: { success: false, error: 'Transaction rejected: User account is suspended by compliance.' } };
  }

  // Atomic claim: only the first settle for a depositId may credit. A repeat
  // call (double-click, retry, second admin tab) finds the row already
  // Completed and is refused instead of double-crediting the investor.
  let claimed = false;
  if (depositId) {
    let claimRes = { rows: [] };
    try { claimRes = await db.query(
      "select id, status from pending_action_queue where id = $1",
      [depositId]
    ); } catch (e) { claimRes = { rows: [] }; }
    const queueRow = claimRes.rows && claimRes.rows[0];
    if (queueRow) {
      claimed = await claimPendingQueueRow(db, depositId, new Date().toISOString()).catch(() => false);
      if (!claimed) {
        return { status: 409, body: { success: false, code: 'already_settled', error: 'This deposit has already been settled.' } };
      }
    }
  }

  const isBalanceFunding = String(fundingMethod || '').toLowerCase() === 'balance';
  const isPlanDep = isPlan === true || Boolean(planName) || Boolean(contractId);
  const rate = Number(dailyRate) || 0.10;
  const profit = Number(dailyProfit) || Number((amt * rate).toFixed(2));

  // Approval activates the plan; it does not pay a day of yield up front. The
  // contract starts at 0.00 and accrues pro-rata toward `profit` over each 24h
  // cycle, so nothing is credited to liquid/profit until the plan has earned it.
  const distributedAdd = 0;
  const principalAdd = (isPlanDep || !isBalanceFunding) ? amt : 0;
  const newLiquid = (Number(curr.liquid_usd) || 0) + (isPlanDep ? 0 : amt);
  const newPort = (Number(curr.balance) || 0) + principalAdd;
  const newProfit = Number(curr.profit_val) || 0;

  const patch = {
    balance: newPort,
    liquid_usd: newLiquid,
    profit_val: newProfit,
    total_deposit: (Number(curr.total_deposit) || 0) + amt
  };
  if (isPlanDep) {
    patch.tier = planName || curr.tier;
    patch.selected_plan = planName || curr.selected_plan;
  }

  const startedAt = new Date().toISOString();
  const contract = isPlanDep ? {
    id: contractId || ('INV-' + Math.floor(1000 + Math.random() * 9000) + '-ACT'),
    planName: planName || 'Investment Plan',
    amount: amt,
    dailyRate: rate,
    dailyProfit: profit,
    startDate: txDate || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    startTimestamp: Date.now(),
    status: 'Active',
    accruedProfit: 0,
    totalEarned: 0,
    fundingMethod: isBalanceFunding ? 'balance' : 'crypto',
    coin: coin || 'BTC',
    txHash: txHash || ''
  } : null;

  const ledger = {
    date: txDate || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    type: txType || (isPlanDep ? 'Plan Investment Approved' : 'Deposit Approved'),
    category: 'deposit',
    asset: txAsset || coin || 'USD Liquid',
    amount: `+$${amt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    txid: txid || txHash || ('TX-' + Math.floor(100000 + Math.random() * 900000)),
    status: 'Completed'
  };

  const ownerKeys = [String(userId), String(userId).toLowerCase()];
  if (userEmail) ownerKeys.push(String(userEmail).trim().toLowerCase());
  const readOwn = (map) => {
    if (!map || typeof map !== 'object') return undefined;
    for (const k of ownerKeys) { if (map[k] !== undefined) return map[k]; }
    return undefined;
  };

  try {
    await mutatePlatformState(db, (state) => {
      if (!state.userInvestments || typeof state.userInvestments !== 'object') state.userInvestments = {};
      if (!state.userTransactions || typeof state.userTransactions !== 'object') state.userTransactions = {};
      if (contract) {
        const cur = readOwn(state.userInvestments);
        const existing = Array.isArray(cur) ? cur.slice() : [];
        const idx = existing.findIndex((inv) => inv && inv.id === contract.id);
        if (idx !== -1) existing[idx] = Object.assign({}, existing[idx], contract);
        else existing.unshift(contract);
        ownerKeys.forEach((k) => { state.userInvestments[k] = existing; });
      }
      const curTxs = readOwn(state.userTransactions);
      const txs = Array.isArray(curTxs) ? curTxs : [];
      const ledgerKey = [ledger.txid, ledger.type, ledger.date].join('|');
      const nextTxs = [ledger]
        .concat(txs.filter((t) => [t && t.txid, t && t.type, t && t.date].join('|') !== ledgerKey))
        .slice(0, 500);
      ownerKeys.forEach((k) => { state.userTransactions[k] = nextTxs; });
      // Flip the shared-state deposit record too — otherwise it stays Pending
      // forever for API-only settles. The admin browser's follow-up push is then
      // a harmless no-op overwrite with the same values.
      if (depositId) {
        for (const listKey of ['platformDeposits', 'pendingDeposits']) {
          if (!Array.isArray(state[listKey])) continue;
          state[listKey] = state[listKey].map((r) => (r && r.id === depositId)
            ? Object.assign({}, r, { status: 'Completed', settledAt: new Date().toISOString() })
            : r);
        }
      }
    });
  } catch (e) {
    if (claimed && depositId) await releasePendingQueueRow(db, depositId).catch(() => {});
    return { status: 503, body: { success: false, error: 'Could not record the contract; the deposit is still pending. Retry.' } };
  }

  const updated = await updateUser(db, userId, patch);
  if (!updated) {
    if (contract) {
      try {
        await mutatePlatformState(db, (state) => {
          const cur = readOwn(state.userInvestments);
          if (!Array.isArray(cur)) return;
          const kept = cur.filter((inv) => !inv || inv.id !== contract.id);
          ownerKeys.forEach((k) => { state.userInvestments[k] = kept; });
        });
      } catch (e) {}
    }
    if (claimed && depositId) await releasePendingQueueRow(db, depositId).catch(() => {});
    return { status: 500, body: { success: false, error: 'Could not credit the investor balance' } };
  }

  if (contract) {
    await upsertInvestment(db, {
      user_id: userId,
      contract_ref: contract.id,
      plan_name: contract.planName,
      deposit_amount: amt,
      amount: amt,
      daily_profit_rate: rate,
      daily_rate: rate,
      daily_profit: profit,
      status: 'active',
      funding_method: contract.fundingMethod,
      tx_hash: txHash || contract.id,
      started_at: startedAt
    }).catch(() => {});
  }

  await insertTransaction(db, {
    user_id: userId,
    type: 'deposit',
    category: 'deposit',
    amount: amt,
    currency: coin || 'USD',
    status: 'completed',
    tx_hash: ledger.txid,
    plan_name: contract ? contract.planName : null,
    notes: 'Approved via Admin Protocol'
  }).catch(() => {});

  return {
    status: 200,
    body: {
      success: true,
      message: 'Deposit approved and balance credited',
      contract,
      ledger,
      balances: { balance: newPort, liquid_usd: newLiquid, profit_val: newProfit }
    }
  };
}

async function rejectDepositAction(db, body) {
  const { depositId, userId, userEmail, amount, fundingMethod, contractId, planName } = body || {};
  const amt = Number(amount) || 0;

  // Atomic claim: only the first call for this queue id may move money. A
  // repeat (double-click, retry, second admin tab) is refused with 409
  // instead of deducting/refunding a second time.
  let claimed = false;
  if (depositId) {
    let claimRes = { rows: [] };
    try { claimRes = await db.query(
      "select id, status from pending_action_queue where id = $1",
      [depositId]
    ); } catch (e) { claimRes = { rows: [] }; }
    const queueRow = claimRes.rows && claimRes.rows[0];
    if (queueRow) {
      claimed = await claimPendingQueueRow(db, depositId, new Date().toISOString()).catch(() => false);
      if (!claimed) {
        return { status: 409, body: { success: false, code: 'already_settled', error: 'This deposit has already been settled.' } };
      }
    }
  }

  if (userId && amt && String(fundingMethod || '').toLowerCase() === 'balance') {
    const curr = await getUserById(db, userId);
    if (curr) {
      let refunded = null;
      try {
        refunded = await updateUser(db, userId, { liquid_usd: (Number(curr.liquid_usd) || 0) + amt });
      } catch (e) { refunded = null; }
      if (!refunded) {
        if (claimed && depositId) await releasePendingQueueRow(db, depositId).catch(() => {});
        return { status: 500, body: { success: false, error: 'Could not refund the escrowed balance' } };
      }
    }
  }

  if (userId) {
    try {
      await mutatePlatformState(db, (state) => {
        if (!state.userInvestments || typeof state.userInvestments !== 'object') return;
        const keys = [String(userId), String(userId).toLowerCase()];
        if (userEmail) keys.push(String(userEmail).trim().toLowerCase());
        const existing = (() => { for (const k of keys) { if (Array.isArray(state.userInvestments[k])) return state.userInvestments[k]; } return []; })();
        const kept = existing.filter((inv) => {
          if (!inv) return false;
          if (contractId && inv.id === contractId) return false;
          if (planName && inv.planName === planName && inv.status !== 'Active' && inv.status !== 'Compounding') return false;
          return true;
        });
        keys.forEach((k) => { state.userInvestments[k] = kept; });
      });
    } catch (e) {
      console.warn('Reject mirror notice:', e);
    }
  }

  if (depositId) {
    await updatePendingQueueStatus(db, depositId, 'Rejected', new Date().toISOString()).catch(() => {});
  }

  return { status: 200, body: { success: true, message: 'Deposit rejected' } };
}

async function approveWithdrawalAction(db, body) {
  const { withdrawalId, userId, amount, coin, destination } = body || {};
  let curr = null;
  if (userId && amount) {
    curr = await getUserById(db, userId);
    if (curr && curr.status === 'suspended') {
      return { status: 403, body: { success: false, error: 'Transaction rejected: User account is suspended by compliance.' } };
    }
  }

  // Atomic claim: only the first call for this queue id may move money. A
  // repeat (double-click, retry, second admin tab) is refused with 409
  // instead of deducting/refunding a second time.
  let claimed = false;
  if (withdrawalId) {
    let claimRes = { rows: [] };
    try { claimRes = await db.query(
      "select id, status from pending_action_queue where id = $1",
      [withdrawalId]
    ); } catch (e) { claimRes = { rows: [] }; }
    const queueRow = claimRes.rows && claimRes.rows[0];
    if (queueRow) {
      claimed = await claimPendingQueueRow(db, withdrawalId, new Date().toISOString()).catch(() => false);
      if (!claimed) {
        return { status: 409, body: { success: false, code: 'already_settled', error: 'This withdrawal has already been settled.' } };
      }
    }
  }

  if (userId && amount) {
    if (!curr) {
      if (claimed && withdrawalId) await releasePendingQueueRow(db, withdrawalId).catch(() => {});
      return { status: 404, body: { success: false, error: 'Investor profile not found' } };
    }
    let debited = null;
    try {
      debited = await updateUser(db, userId, {
        balance: Math.max(0, (Number(curr.balance) || 0) - Number(amount)),
        liquid_usd: Math.max(0, (Number(curr.liquid_usd) || 0) - Number(amount)),
        total_withdrawn: (Number(curr.total_withdrawn) || 0) + Number(amount)
      });
    } catch (e) { debited = null; }
    if (!debited) {
      if (claimed && withdrawalId) await releasePendingQueueRow(db, withdrawalId).catch(() => {});
      return { status: 500, body: { success: false, error: 'Could not debit the investor balance' } };
    }
  }

  if (userId) {
    await insertTransaction(db, {
      user_id: userId,
      type: 'withdrawal',
      category: 'withdrawal',
      amount: Number(amount) || 100,
      currency: coin || 'USDT',
      status: 'completed',
      wallet_address: destination || '',
      notes: 'Settled via Admin Verification Protocol'
    }).catch(() => {});
  }

  if (withdrawalId && !claimed) {
    await updatePendingQueueStatus(db, withdrawalId, 'Completed', new Date().toISOString()).catch(() => {});
  }

  return { status: 200, body: { success: true, message: 'Withdrawal approved and settled' } };
}

/**
 * Shared request handler for `/api/admin-users`.
 */
export async function handleAdminUsers({
  method,
  authorization,
  query = {},
  body = {},
  env = {},
  db = null,
 request = null
}) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const gate = await guardAdminUsers({ method: upperMethod, authorization, body, env, db, request });
  if (!gate.ok) {
    return { status: gate.status, body: gate.body };
  }

  const cfg = getServerConfig(env, gate.db);
  const allowedBody = gate.body || {};

  try {
    if (upperMethod === 'GET') {
      const users = await listAdminUsersWithAuthSync(cfg.db);
      return { status: 200, body: { success: true, users } };
    }

    if (upperMethod === 'PATCH') {
      return await patchProfile(cfg.db, allowedBody, false);
    }

    if (upperMethod === 'DELETE') {
      const id = allowedBody.id || query.id;
      const email = allowedBody.email || query.email;
      if (!id && !email) {
        return { status: 400, body: { success: false, error: 'User ID or email is required for deletion' } };
      }
      const purged = await purgeUserEverywhere(cfg.db, { id, email }, gate.caller);
      return { status: 200, body: { success: true, deletedId: purged.deletedId, deletedEmail: purged.deletedEmail } };
    }

    if (upperMethod === 'POST') {
      const action = allowedBody.action || '';
      if (action === 'get_platform_state') {
        const state = await mutatePlatformState(cfg.db, () => null).then((r) => r.state).catch(() => ({}));
        return { status: 200, body: { success: true, state } };
      }
      if (action === 'sync_platform_state') {
        const { field, id, email, data, isVerified, fullState } = allowedBody;
        const { state } = await mutatePlatformState(cfg.db, (current) => {
          if (fullState && typeof fullState === 'object') {
            Object.assign(current, fullState);
          } else if (field === 'userVerifications') {
            if (!current.userVerifications || typeof current.userVerifications !== 'object') current.userVerifications = {};
            if (id) {
              current.userVerifications[id] = Boolean(isVerified);
              current.userVerifications[String(id).toLowerCase()] = Boolean(isVerified);
            }
            if (email) current.userVerifications[email.toLowerCase()] = Boolean(isVerified);
          } else if (field === 'userInvestments') {
            if (!current.userInvestments || typeof current.userInvestments !== 'object') current.userInvestments = {};
            if (id) {
              current.userInvestments[id] = data;
              current.userInvestments[String(id).toLowerCase()] = data;
            }
            if (email) current.userInvestments[email.toLowerCase()] = data;
          }
        });
        return { status: 200, body: { success: true, state } };
      }
      if (action === 'set_password') {
        const newPassword = String(allowedBody.password || '');
        if (newPassword.length < 8) {
          return { status: 400, body: { success: false, error: 'A password of at least 8 characters is required' } };
        }
        const targetId = allowedBody.id || gate.caller.id;
        const updated = await updateUser(cfg.db, targetId, { password_hash: await hashPassword(newPassword) });
        if (!updated) {
          return { status: 404, body: { success: false, error: 'User not found' } };
        }
        return { status: 200, body: { success: true, userId: targetId } };
      }
      if (action === 'approve_deposit') return await approveDepositAction(cfg.db, allowedBody);
      if (action === 'reject_deposit') return await rejectDepositAction(cfg.db, allowedBody);
      if (action === 'approve_withdrawal') return await approveWithdrawalAction(cfg.db, allowedBody);
      if (action === 'get_pending_queue') {
        const queue = await getUnifiedPendingQueue(cfg.db);
        return { status: 200, body: { success: true, queue } };
      }
      if (action === 'sync_pending_queue') {
        await syncUnifiedPendingQueue(cfg.db, allowedBody.items, gate.caller);
        return { status: 200, body: { success: true, message: 'Queue synchronized' } };
      }
      if (action === 'reset_pending_queue') {
        await resetUnifiedPendingQueue(cfg.db);
        return { status: 200, body: { success: true, message: 'Pending Action Queue reset successfully' } };
      }
      if (action === 'delete_pending_queue_item') {
        await deleteUnifiedQueueItem(cfg.db, allowedBody.id, gate.caller);
        return { status: 200, body: { success: true, deletedId: allowedBody.id || null } };
      }
      if (action === 'create' || (!allowedBody.id && allowedBody.email)) {
        return await createUserAccount(cfg.db, allowedBody);
      }
      return await patchProfile(cfg.db, allowedBody, false);
    }

    return { status: 405, body: { success: false, error: 'Method not allowed' } };
  } catch (err) {
    return {
      status: err && err.status ? err.status : 500,
      body: { success: false, error: (err && err.message) || 'Error processing request' }
    };
  }
}
