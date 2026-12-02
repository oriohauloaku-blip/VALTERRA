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
  const { depositId, userId, amount, planName, dailyRate, dailyProfit, txHash, coin } = body || {};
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
          balance: (Number(curr.balance) || 0) + Number(amount),
          liquid_usd: (Number(curr.liquid_usd) || 0) + Number(amount),
          total_deposit: (Number(curr.total_deposit) || 0) + Number(amount),
          tier: planName || curr.tier,
          selected_plan: planName || curr.selected_plan,
          updated_at: new Date().toISOString()
        })
      });
    }
  }

  if (userId) {
    await fetchImpl(`${cfg.url}/rest/v1/investments`, {
      method: 'POST',
      headers: srvHeaders(cfg.serviceKey),
      body: JSON.stringify({
        user_id: userId,
        plan_name: planName || 'Investment Plan',
        deposit_amount: Number(amount) || 1000,
        amount: Number(amount) || 1000,
        daily_profit_rate: Number(dailyRate) || 0.1,
        daily_rate: Number(dailyRate) || 0.1,
        daily_profit: Number(dailyProfit) || ((Number(amount) || 1000) * 0.1),
        status: 'active',
        funding_method: 'crypto',
        tx_hash: txHash || '',
        started_at: new Date().toISOString()
      })
    }).catch(() => {});

    await fetchImpl(`${cfg.url}/rest/v1/transactions`, {
      method: 'POST',
      headers: srvHeaders(cfg.serviceKey),
      body: JSON.stringify({
        user_id: userId,
        type: 'deposit',
        category: 'deposit',
        amount: Number(amount) || 1000,
        currency: coin || 'USD',
        status: 'completed',
        tx_hash: txHash || '',
        plan_name: planName || 'Investment Plan',
        notes: 'Approved via Admin Protocol'
      })
    }).catch(() => {});
  }

  if (depositId) {
    await fetchImpl(`${cfg.url}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(depositId)}`, {
      method: 'PATCH',
      headers: srvHeaders(cfg.serviceKey),
      body: JSON.stringify({ status: 'Completed', settled_at: new Date().toISOString() })
    }).catch(() => {});
  }

  return { status: 200, body: { success: true, message: 'Deposit approved and balance credited' } };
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
