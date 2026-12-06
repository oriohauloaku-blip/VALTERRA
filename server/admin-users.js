// Shared handler for /api/admin-users across Next.js App Router and Cloudflare Pages Functions.
// Uses guardAdminUsers() in server/core.js to enforce authentication and RBAC before executing.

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

function srvHeaders(serviceKey, extra = {}) {
  return Object.assign(
    {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json'
    },
    extra
  );
}

async function patchProfile(cfg, body, callerIsCreate = false, fetchImpl = fetch) {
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
      await mutatePlatformState(
        cfg,
        (current) => {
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
        },
        fetchImpl
      );
    } catch (vErr) {
      console.warn('Sync verification notice:', vErr);
    }
  }

  if (!callerIsCreate && id && id.length > 20 && (is_verified !== undefined || verification_status !== undefined)) {
    try {
      const resolvedVerBool = is_verified !== undefined ? Boolean(is_verified) : verification_status === 'verified';
      await fetchImpl(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: srvHeaders(cfg.serviceKey),
        body: JSON.stringify({
          user_metadata: {
            is_verified: is_verified !== undefined ? Boolean(is_verified) : undefined,
            verification_status: verification_status || (is_verified ? 'verified' : 'pending'),
            email_link_verified: resolvedVerBool,
            manual_verification_override: resolvedVerBool ? null : 'pending'
          }
        })
      });
    } catch (aErr) {}
  }

  const patchBody = { updated_at: new Date().toISOString() };
  if (full_name !== undefined) patchBody.full_name = full_name;
  if (phone !== undefined) patchBody.phone = phone;
  if (balance !== undefined) patchBody.balance = Number(balance);
  if (liquid_usd !== undefined) patchBody.liquid_usd = Number(liquid_usd);
  if (profit_val !== undefined) patchBody.profit_val = Number(profit_val);
  if (gold_balance_grams !== undefined) patchBody.gold_balance_grams = Number(gold_balance_grams);
  if (selected_plan !== undefined) patchBody.selected_plan = selected_plan;
  if (tier !== undefined) patchBody.tier = tier;
  if (is_verified !== undefined) patchBody.is_verified = Boolean(is_verified);
  if (verification_status !== undefined) patchBody.verification_status = verification_status;
  if (status !== undefined) {
    patchBody.status = String(status).toLowerCase();
  } else if (is_verified !== undefined) {
    patchBody.status = is_verified ? 'active' : 'pending';
  }

  const sbRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: srvHeaders(cfg.serviceKey, { Prefer: 'return=representation' }),
    body: JSON.stringify(patchBody)
  });

  if (!sbRes.ok) {
    const errText = await sbRes.text();
    return { status: sbRes.status, body: { success: false, error: errText } };
  }

  const updated = await sbRes.json();
  const updatedUser = (Array.isArray(updated) && updated[0]) || {};
  if (is_verified !== undefined) {
    updatedUser.is_verified = Boolean(is_verified);
    updatedUser.verification_status = verification_status || (is_verified ? 'verified' : 'pending');
  }
  return { status: 200, body: { success: true, user: updatedUser } };
}

async function createUserAccount(cfg, body, fetchImpl = fetch) {
  const { email, full_name, phone, tier, selected_plan, balance, password, status, is_verified, verification_status } = body || {};
  if (!email) {
    return { status: 400, body: { success: false, error: 'Email is required to create an account' } };
  }

  const planName = tier || selected_plan || 'Standard Investor';
  const userPass = password || 'ValterraInvestor2026!';
  const isVerBool = is_verified === true;
  const verStatusStr = verification_status || (isVerBool ? 'verified' : 'pending');

  const authRes = await fetchImpl(`${cfg.url}/auth/v1/admin/users`, {
    method: 'POST',
    headers: srvHeaders(cfg.serviceKey),
    body: JSON.stringify({
      email: String(email).trim().toLowerCase(),
      password: userPass,
      email_confirm: true,
      user_metadata: {
        full_name: full_name || String(email).split('@')[0],
        phone: phone || '',
        selected_plan: planName,
        tier: planName,
        is_verified: isVerBool,
        verification_status: verStatusStr,
        email_link_verified: isVerBool,
        email_confirm_bypassed: !isVerBool
      }
    })
  });

  if (!authRes.ok) {
    const errText = await authRes.text();
    let errMsg = errText;
    try {
      const parsed = JSON.parse(errText);
      if (parsed.error_code === 'email_exists' || (parsed.msg && parsed.msg.toLowerCase().includes('already'))) {
        errMsg = 'An account with this email address already exists. Please log in.';
      } else if (parsed.msg || parsed.message) {
        errMsg = parsed.msg || parsed.message;
      }
    } catch (e) {}
    return { status: authRes.status, body: { success: false, error: errMsg } };
  }

  const authData = await authRes.json();
  const newUserId = authData.id;
  await new Promise((r) => setTimeout(r, 400));

  await patchProfile(
    cfg,
    {
      id: newUserId,
      email,
      full_name,
      phone,
      balance,
      status: status ? String(status).toLowerCase() : (isVerBool ? 'active' : 'pending'),
      is_verified: isVerBool,
      verification_status: verStatusStr
    },
    true,
    fetchImpl
  ).catch(() => {});

  const profRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(newUserId)}&select=*`, {
    headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}` }
  });
  let profile = null;
  if (profRes.ok) {
    const profData = await profRes.json();
    profile = (Array.isArray(profData) && profData[0]) || null;
  }

  return { status: 201, body: { success: true, user: profile || authData } };
}

async function approveDepositAction(cfg, body, fetchImpl = fetch) {
  const {
    depositId, userId, userEmail, amount, planName, dailyRate, dailyProfit,
    txHash, coin, fundingMethod, isPlan, contractId, txid, txType, txDate, txAsset
  } = body || {};

  const amt = Number(amount) || 0;
  if (!userId || !amt) {
    return { status: 400, body: { success: false, error: 'userId and amount are required to settle a deposit' } };
  }

  const pRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*`, {
    headers: srvHeaders(cfg.serviceKey)
  });
  if (!pRes.ok) {
    return { status: 502, body: { success: false, error: 'Could not read the investor profile' } };
  }
  const pData = await pRes.json();
  const curr = (Array.isArray(pData) && pData[0]) || null;
  if (!curr) {
    return { status: 404, body: { success: false, error: 'Investor profile not found' } };
  }
  if (curr.status === 'suspended') {
    return { status: 403, body: { success: false, error: 'Transaction rejected: User account is suspended by compliance.' } };
  }

  const isBalanceFunding = String(fundingMethod || '').toLowerCase() === 'balance';
  const isPlanDep = isPlan === true || Boolean(planName) || Boolean(contractId);
  const rate = Number(dailyRate) || 0.10;
  const profit = Number(dailyProfit) || Number((amt * rate).toFixed(2));

  // Principal enters the portfolio on approval. Balance escrow never left liquid,
  // and crypto funding never touched it either, so only a non-plan crypto deposit
  // adds to liquid here.
  const distributedAdd = isPlanDep ? profit : 0;
  const principalAdd = (isPlanDep || !isBalanceFunding) ? amt : 0;
  const newLiquid = (Number(curr.liquid_usd) || 0) + distributedAdd + (isPlanDep ? 0 : amt);
  const newPort = (Number(curr.balance) || 0) + principalAdd + distributedAdd;
  const newProfit = isPlanDep ? Math.max(Number(curr.profit_val) || 0, profit) : (Number(curr.profit_val) || 0);

  const patch = {
    balance: newPort,
    liquid_usd: newLiquid,
    profit_val: newProfit,
    total_deposit: (Number(curr.total_deposit) || 0) + amt,
    updated_at: new Date().toISOString()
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
    accruedProfit: profit,
    totalEarned: profit,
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

  // The contract must exist in PLATFORM_STATE before any money moves: that blob
  // is the only thing the investor and admin dashboards read. If this write
  // fails the settle fails, so a phantom contract can never be shown.
  const ownerKeys = [String(userId), String(userId).toLowerCase()];
  if (userEmail) ownerKeys.push(String(userEmail).trim().toLowerCase());
  const readOwn = (map) => {
    if (!map || typeof map !== 'object') return undefined;
    for (const k of ownerKeys) { if (map[k] !== undefined) return map[k]; }
    return undefined;
  };

  try {
    await mutatePlatformState(cfg, (state) => {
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
    }, fetchImpl);
  } catch (e) {
    return { status: 503, body: { success: false, error: 'Could not record the contract; the deposit is still pending. Retry.' } };
  }

  const patchRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: srvHeaders(cfg.serviceKey),
    body: JSON.stringify(patch)
  });
  if (!patchRes.ok) {
    // Undo the contract so the dashboards never show an uncredited plan.
    if (contract) {
      try {
        await mutatePlatformState(cfg, (state) => {
          const cur = readOwn(state.userInvestments);
          if (!Array.isArray(cur)) return;
          const kept = cur.filter((inv) => !inv || inv.id !== contract.id);
          ownerKeys.forEach((k) => { state.userInvestments[k] = kept; });
        }, fetchImpl);
      } catch (e) {}
    }
    return { status: patchRes.status, body: { success: false, error: await patchRes.text() } };
  }

  if (contract) {
    await fetchImpl(`${cfg.url}/rest/v1/investments`, {
      method: 'POST',
      headers: srvHeaders(cfg.serviceKey, { Prefer: 'resolution=merge-duplicates' }),
      body: JSON.stringify({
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
      })
    }).catch(() => {});
  }

  await fetchImpl(`${cfg.url}/rest/v1/transactions`, {
    method: 'POST',
    headers: srvHeaders(cfg.serviceKey),
    body: JSON.stringify({
      user_id: userId,
      type: 'deposit',
      category: 'deposit',
      amount: amt,
      currency: coin || 'USD',
      status: 'completed',
      tx_hash: ledger.txid,
      plan_name: contract ? contract.planName : null,
      notes: 'Approved via Admin Protocol'
    })
  }).catch(() => {});

  if (depositId) {
    await fetchImpl(`${cfg.url}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(depositId)}`, {
      method: 'PATCH',
      headers: srvHeaders(cfg.serviceKey),
      body: JSON.stringify({ status: 'Completed', settled_at: new Date().toISOString() })
    }).catch(() => {});
  }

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

async function rejectDepositAction(cfg, body, fetchImpl = fetch) {
  const { depositId, userId, userEmail, amount, fundingMethod, contractId, planName } = body || {};
  const amt = Number(amount) || 0;

  if (userId && amt && String(fundingMethod || '').toLowerCase() === 'balance') {
    const pRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*`, {
      headers: srvHeaders(cfg.serviceKey)
    });
    if (pRes.ok) {
      const pData = await pRes.json();
      const curr = (Array.isArray(pData) && pData[0]) || null;
      if (curr) {
        await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
          method: 'PATCH',
          headers: srvHeaders(cfg.serviceKey),
          body: JSON.stringify({
            liquid_usd: (Number(curr.liquid_usd) || 0) + amt,
            updated_at: new Date().toISOString()
          })
        }).catch(() => {});
      }
    }
  }

  if (userId) {
    try {
      await mutatePlatformState(cfg, (state) => {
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
      }, fetchImpl);
    } catch (e) {
      console.warn('Reject mirror notice:', e);
    }
  }

  if (depositId) {
    await fetchImpl(`${cfg.url}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(depositId)}`, {
      method: 'PATCH',
      headers: srvHeaders(cfg.serviceKey),
      body: JSON.stringify({ status: 'Rejected', settled_at: new Date().toISOString() })
    }).catch(() => {});
  }

  return { status: 200, body: { success: true, message: 'Deposit rejected' } };
}

async function approveWithdrawalAction(cfg, body, fetchImpl = fetch) {
  const { withdrawalId, userId, amount, coin, destination } = body || {};
  if (userId && amount) {
    const pRes = await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*`, {
      headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}` }
    });
    if (pRes.ok) {
      const pData = await pRes.json();
      const curr = (Array.isArray(pData) && pData[0]) || {};
      if (curr.status === 'suspended') {
        return { status: 403, body: { success: false, error: 'Transaction rejected: User account is suspended by compliance.' } };
      }
      await fetchImpl(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: srvHeaders(cfg.serviceKey),
        body: JSON.stringify({
          balance: Math.max(0, (Number(curr.balance) || 0) - Number(amount)),
          liquid_usd: Math.max(0, (Number(curr.liquid_usd) || 0) - Number(amount)),
          total_withdrawn: (Number(curr.total_withdrawn) || 0) + Number(amount),
          updated_at: new Date().toISOString()
        })
      });
    }
  }

  if (userId) {
    await fetchImpl(`${cfg.url}/rest/v1/transactions`, {
      method: 'POST',
      headers: srvHeaders(cfg.serviceKey),
      body: JSON.stringify({
        user_id: userId,
        type: 'withdrawal',
        category: 'withdrawal',
        amount: Number(amount) || 100,
        currency: coin || 'USDT',
        status: 'completed',
        wallet_address: destination || '',
        notes: 'Settled via Admin Verification Protocol'
      })
    }).catch(() => {});
  }

  if (withdrawalId) {
    await fetchImpl(`${cfg.url}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(withdrawalId)}`, {
      method: 'PATCH',
      headers: srvHeaders(cfg.serviceKey),
      body: JSON.stringify({ status: 'Completed', settled_at: new Date().toISOString() })
    }).catch(() => {});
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
  fetchImpl = fetch
}) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const gate = await guardAdminUsers({ method: upperMethod, authorization, body, env, fetchImpl });
  if (!gate.ok) {
    return { status: gate.status, body: gate.body };
  }

  let cfg;
  try {
    cfg = getServerConfig(env);
  } catch (err) {
    return { status: err && err.status ? err.status : 500, body: { success: false, error: err.message } };
  }

  const allowedBody = gate.body || {};

  try {
    if (upperMethod === 'GET') {
      const profiles = await listAdminUsersWithAuthSync(cfg, fetchImpl);
      return { status: 200, body: { success: true, users: profiles } };
    }

    if (upperMethod === 'PATCH') {
      return await patchProfile(cfg, allowedBody, false, fetchImpl);
    }

    if (upperMethod === 'DELETE') {
      const id = allowedBody.id || query.id;
      const email = allowedBody.email || query.email;
      if (!id && !email) {
        return { status: 400, body: { success: false, error: 'User ID or email is required for deletion' } };
      }
      const purged = await purgeUserEverywhere(cfg, { id, email }, gate.caller, fetchImpl);
      return { status: 200, body: { success: true, deletedId: purged.deletedId, deletedEmail: purged.deletedEmail } };
    }

    if (upperMethod === 'POST') {
      const action = allowedBody.action || '';
      if (action === 'get_platform_state') {
        const stRes = await fetchImpl(`${cfg.url}/rest/v1/system_wallets?symbol=eq.PLATFORM_STATE&select=*`, {
          headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}` }
        });
        if (!stRes.ok) return { status: 200, body: { success: true, state: {} } };
        const stData = await stRes.json();
        const state = stData && stData[0] && stData[0].address ? JSON.parse(stData[0].address) : {};
        return { status: 200, body: { success: true, state } };
      }
      if (action === 'sync_platform_state') {
        const { field, id, email, data, isVerified, fullState } = allowedBody;
        const { state } = await mutatePlatformState(
          cfg,
          (current) => {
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
          },
          fetchImpl
        );
        return { status: 200, body: { success: true, state } };
      }
      if (action === 'approve_deposit') return await approveDepositAction(cfg, allowedBody, fetchImpl);
      if (action === 'reject_deposit') return await rejectDepositAction(cfg, allowedBody, fetchImpl);
      if (action === 'approve_withdrawal') return await approveWithdrawalAction(cfg, allowedBody, fetchImpl);
      if (action === 'get_pending_queue') {
        const queue = await getUnifiedPendingQueue(cfg, fetchImpl);
        return { status: 200, body: { success: true, queue } };
      }
      if (action === 'sync_pending_queue') {
        await syncUnifiedPendingQueue(cfg, allowedBody.items, gate.caller, fetchImpl);
        return { status: 200, body: { success: true, message: 'Queue synchronized' } };
      }
      if (action === 'reset_pending_queue') {
        await resetUnifiedPendingQueue(cfg, fetchImpl);
        return { status: 200, body: { success: true, message: 'Pending Action Queue reset successfully' } };
      }
      if (action === 'delete_pending_queue_item') {
        await deleteUnifiedQueueItem(cfg, allowedBody.id, gate.caller, fetchImpl);
        return { status: 200, body: { success: true, deletedId: allowedBody.id || null } };
      }
      if (action === 'create' || (!allowedBody.id && allowedBody.email)) {
        return await createUserAccount(cfg, allowedBody, fetchImpl);
      }
      return await patchProfile(cfg, allowedBody, false, fetchImpl);
    }

    return { status: 405, body: { success: false, error: 'Method not allowed' } };
  } catch (err) {
    return {
      status: err && err.status ? err.status : 500,
      body: { success: false, error: (err && err.message) || 'Error processing request' }
    };
  }
}
