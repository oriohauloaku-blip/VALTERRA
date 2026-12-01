// Vercel Serverless Function: /api/admin-users
// Securely retrieves, updates, and manages registered investor accounts from Supabase using server-side credentials.

import { guardAdminUsers, mutatePlatformState } from '../server/core.js';

// Every request is authenticated first (see server/core.js authorizeAdminUsersRequest).
export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return legacyHandler(req, res);
  }
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  const gate = await guardAdminUsers({
    method: req.method,
    authorization: req.headers.authorization,
    body,
    env: process.env
  });
  if (!gate.ok) {
    return res.status(gate.status).json(gate.body);
  }
  req.body = gate.body;
  return legacyHandler(req, res);
}

async function legacyHandler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,POST,DELETE');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, x-admin-token'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://tnqckqezqbumqdriwcsx.supabase.co';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    return res.status(500).json({ success: false, error: 'Server is not configured: SUPABASE_SERVICE_ROLE_KEY is missing' });
  }

  // Every non-OPTIONS call has already passed guardAdminUsers() in handler().
  const isAuthorizedAdmin = () => Boolean(req.headers['authorization']);

  // GET: Fetch all registered users & platform state (Admin Only)
  if (req.method === 'GET') {
    if (!isAuthorizedAdmin()) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Administrator authentication required' });
    }

    try {
      const sbRes = await fetch(`${supabaseUrl}/rest/v1/profiles?select=*&order=created_at.desc`, {
        headers: {
          'apikey': serviceKey,
          'Authorization': `Bearer ${serviceKey}`,
          'Content-Type': 'application/json'
        }
      });

      if (!sbRes.ok) {
        const errText = await sbRes.text();
        return res.status(sbRes.status).json({ success: false, error: errText });
      }

      const profiles = await sbRes.json();
      return res.status(200).json({ success: true, users: profiles });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message || 'Error fetching users' });
    }
  }

  // POST: Create a new account or manage platform sync
  if (req.method === 'POST') {
    const body = req.body || {};
    const action = body.action || '';

    // 1. Platform State Sync (Read / Write)
    if (action === 'get_platform_state') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      try {
        const stRes = await fetch(`${supabaseUrl}/rest/v1/system_wallets?symbol=eq.PLATFORM_STATE&select=*`, {
          headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
        });
        if (!stRes.ok) return res.status(200).json({ success: true, state: {} });
        const stData = await stRes.json();
        const state = (stData && stData[0] && stData[0].address) ? JSON.parse(stData[0].address) : {};
        return res.status(200).json({ success: true, state });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    if (action === 'sync_platform_state') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      try {
        const { field, id, email, data, isVerified, fullState } = body;
        const { state } = await mutatePlatformState({ url: supabaseUrl, serviceKey }, (current) => {
          if (fullState && typeof fullState === 'object') {
            Object.assign(current, fullState);
          } else if (field === 'userVerifications') {
            if (!current.userVerifications || typeof current.userVerifications !== 'object') current.userVerifications = {};
            if (id) current.userVerifications[id] = Boolean(isVerified);
            if (id) current.userVerifications[String(id).toLowerCase()] = Boolean(isVerified);
            if (email) current.userVerifications[email.toLowerCase()] = Boolean(isVerified);
          } else if (field === 'userInvestments') {
            if (!current.userInvestments || typeof current.userInvestments !== 'object') current.userInvestments = {};
            if (id) current.userInvestments[id] = data;
            if (id) current.userInvestments[String(id).toLowerCase()] = data;
            if (email) current.userInvestments[email.toLowerCase()] = data;
          }
        });

        return res.status(200).json({ success: true, state });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    // 2. Deposit Approval
    if (action === 'approve_deposit') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      const { depositId, userId, amount, planName, dailyRate, dailyProfit, txHash, coin } = body;
      try {
        // Credit profile balance
        if (userId && amount) {
          const pRes = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*`, {
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
          });
          if (pRes.ok) {
            const pData = await pRes.json();
            const curr = pData[0] || {};
            if (curr.status === 'suspended') {
              return res.status(403).json({ success: false, error: 'Transaction rejected: User account is suspended by compliance.' });
            }
            const newBal = (Number(curr.balance) || 0) + Number(amount);
            const newLiq = (Number(curr.liquid_usd) || 0) + Number(amount);
            const newTot = (Number(curr.total_deposit) || 0) + Number(amount);
            await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
              method: 'PATCH',
              headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                balance: newBal,
                liquid_usd: newLiq,
                total_deposit: newTot,
                tier: planName || curr.tier,
                selected_plan: planName || curr.selected_plan,
                updated_at: new Date().toISOString()
              })
            });
          }
        }

        // Insert investment contract
        if (userId) {
          await fetch(`${supabaseUrl}/rest/v1/investments`, {
            method: 'POST',
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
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
        }

        // Record transaction
        if (userId) {
          await fetch(`${supabaseUrl}/rest/v1/transactions`, {
            method: 'POST',
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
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

        // Update dedicated pending_action_queue table if present
        if (depositId) {
          await fetch(`${supabaseUrl}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(depositId)}`, {
            method: 'PATCH',
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'Completed', settled_at: new Date().toISOString() })
          }).catch(() => {});
        }

        return res.status(200).json({ success: true, message: 'Deposit approved and balance credited' });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    // 3. Withdrawal Approval
    if (action === 'approve_withdrawal') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      const { withdrawalId, userId, amount, coin, destination } = body;
      try {
        if (userId && amount) {
          const pRes = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=*`, {
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
          });
          if (pRes.ok) {
            const pData = await pRes.json();
            const curr = pData[0] || {};
            if (curr.status === 'suspended') {
              return res.status(403).json({ success: false, error: 'Transaction rejected: User account is suspended by compliance.' });
            }
            const newBal = Math.max(0, (Number(curr.balance) || 0) - Number(amount));
            const newLiq = Math.max(0, (Number(curr.liquid_usd) || 0) - Number(amount));
            const newWd = (Number(curr.total_withdrawn) || 0) + Number(amount);
            await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`, {
              method: 'PATCH',
              headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                balance: newBal,
                liquid_usd: newLiq,
                total_withdrawn: newWd,
                updated_at: new Date().toISOString()
              })
            });
          }
        }

        // Record withdrawal transaction
        if (userId) {
          await fetch(`${supabaseUrl}/rest/v1/transactions`, {
            method: 'POST',
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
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

        // Update dedicated pending_action_queue table if present
        if (withdrawalId) {
          await fetch(`${supabaseUrl}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(withdrawalId)}`, {
            method: 'PATCH',
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'Completed', settled_at: new Date().toISOString() })
          }).catch(() => {});
        }

        return res.status(200).json({ success: true, message: 'Withdrawal approved and settled' });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    // 3a. Get Pending Action Queue from Database
    if (action === 'get_pending_queue') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      try {
        const qRes = await fetch(`${supabaseUrl}/rest/v1/pending_action_queue?select=*&order=created_at.desc`, {
          headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
        });
        if (qRes.ok) {
          const queue = await qRes.json();
          return res.status(200).json({ success: true, queue: Array.isArray(queue) ? queue : [] });
        }
        return res.status(200).json({ success: true, queue: [] });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    // 3b. Sync / Push to Pending Action Queue Table
    if (action === 'sync_pending_queue') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      try {
        const { items } = body;
        if (Array.isArray(items) && items.length > 0) {
          await fetch(`${supabaseUrl}/rest/v1/pending_action_queue`, {
            method: 'POST',
            headers: {
              'apikey': serviceKey,
              'Authorization': `Bearer ${serviceKey}`,
              'Content-Type': 'application/json',
              'Prefer': 'resolution=merge-duplicates'
            },
            body: JSON.stringify(items)
          });
        }
        return res.status(200).json({ success: true, message: 'Queue synchronized' });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    // 3c. Reset Pending Action Queue
    if (action === 'reset_pending_queue') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      try {
        // Call RPC reset_pending_action_queue or fallback delete all
        const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/reset_pending_action_queue`, {
          method: 'POST',
          headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        });
        if (!rpcRes.ok) {
          await fetch(`${supabaseUrl}/rest/v1/pending_action_queue?status=eq.Pending`, {
            method: 'DELETE',
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
          });
        }
        try {
          await mutatePlatformState({ url: supabaseUrl, serviceKey }, (current) => {
            const isNotPending = (r) => r && String(r.status || '').toLowerCase() !== 'pending';
            if (Array.isArray(current.platformDeposits)) current.platformDeposits = current.platformDeposits.filter(isNotPending);
            if (Array.isArray(current.pendingDeposits)) current.pendingDeposits = current.pendingDeposits.filter(isNotPending);
            if (Array.isArray(current.platformWithdrawals)) current.platformWithdrawals = current.platformWithdrawals.filter(isNotPending);
            if (Array.isArray(current.pendingWithdrawals)) current.pendingWithdrawals = current.pendingWithdrawals.filter(isNotPending);
          });
        } catch (stateErr) {}
        return res.status(200).json({ success: true, message: 'Pending Action Queue reset successfully' });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    // 3d. Delete single Pending Action Queue row
    if (action === 'delete_pending_queue_item') {
      if (!isAuthorizedAdmin()) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
      }
      try {
        const targetId = body.id;
        if (targetId) {
          await fetch(`${supabaseUrl}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(targetId)}`, {
            method: 'DELETE',
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
          });
        }
        return res.status(200).json({ success: true, deletedId: targetId || null });
      } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
      }
    }

    // 4. Create Account (Registration or Admin Provisioning)
    try {
      const { email, full_name, phone, tier, selected_plan, balance, password, status, is_verified, verification_status } = body;
      if (!email) {
        return res.status(400).json({ success: false, error: 'Email is required to create an account' });
      }

      const planName = tier || selected_plan || 'Standard Investor';
      const userPass = password || 'ValterraInvestor2026!';
      const isVerBool = is_verified === true;
      const verStatusStr = verification_status || (isVerBool ? 'verified' : 'pending');

      // Create in Supabase Auth Admin
      const authRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
        method: 'POST',
        headers: {
          'apikey': serviceKey,
          'Authorization': `Bearer ${serviceKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password: userPass,
          email_confirm: true,
          user_metadata: {
            full_name: full_name || email.split('@')[0],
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
        return res.status(authRes.status).json({ success: false, error: errMsg });
      }

      const authData = await authRes.json();
      const newUserId = authData.id;

      // Small delay to allow DB trigger handle_new_user to populate profiles
      await new Promise(r => setTimeout(r, 400));

      // 2. Sync verification to persistent PLATFORM_STATE
      try {
        await mutatePlatformState({ url: supabaseUrl, serviceKey }, (current) => {
          if (!current.userVerifications || typeof current.userVerifications !== 'object') current.userVerifications = {};
          if (newUserId) current.userVerifications[newUserId] = isVerBool;
          if (newUserId) current.userVerifications[String(newUserId).toLowerCase()] = isVerBool;
          if (email) current.userVerifications[email.toLowerCase()] = isVerBool;
        });
      } catch (stErr) {
        console.warn('Sync creation verification notice:', stErr);
      }

      // 3. Update additional fields in public.profiles

      const patchProfile = {
        updated_at: new Date().toISOString(),
        is_verified: isVerBool,
        verification_status: verStatusStr,
        status: status ? String(status).toLowerCase() : (isVerBool ? 'active' : 'pending')
      };
      if (balance !== undefined) patchProfile.balance = Number(balance);
      if (full_name) patchProfile.full_name = full_name;
      if (phone) patchProfile.phone = phone;

      await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(newUserId)}`, {
        method: 'PATCH',
        headers: {
          'apikey': serviceKey,
          'Authorization': `Bearer ${serviceKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(patchProfile)
      }).catch(() => {});

      // Fetch created profile
      const profRes = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(newUserId)}&select=*`, {
        headers: {
          'apikey': serviceKey,
          'Authorization': `Bearer ${serviceKey}`
        }
      });

      let profile = null;
      if (profRes.ok) {
        const profData = await profRes.json();
        profile = profData[0] || null;
      }

      return res.status(201).json({ success: true, user: profile || authData });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message || 'Error creating user' });
    }
  }

  // PATCH: Update user profile (Admin Only)
  if (req.method === 'PATCH') {
    if (!isAuthorizedAdmin()) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Administrator access required' });
    }

    try {
      const { id, email, full_name, phone, balance, liquid_usd, profit_val, gold_balance_grams, selected_plan, tier, status, is_verified, verification_status } = req.body || {};
      if (!id) {
        return res.status(400).json({ success: false, error: 'User ID is required' });
      }

      // 1. Sync manual verification status to persistent platform state
      if (is_verified !== undefined) {
        try {
          await mutatePlatformState({ url: supabaseUrl, serviceKey }, (current) => {
            if (!current.userVerifications || typeof current.userVerifications !== 'object') current.userVerifications = {};
            if (id) current.userVerifications[id] = Boolean(is_verified);
            if (id) current.userVerifications[String(id).toLowerCase()] = Boolean(is_verified);
            if (email) current.userVerifications[email.toLowerCase()] = Boolean(is_verified);
          });
        } catch (vErr) {
          console.warn('Sync verification notice:', vErr);
        }
      }

      // 2. Update auth.users metadata if UUID
      if (id && id.length > 20 && (is_verified !== undefined || verification_status !== undefined)) {
        try {
          const resolvedVerBool = is_verified !== undefined ? Boolean(is_verified) : (verification_status === 'verified');
          await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
            method: 'PUT',
            headers: {
              'apikey': serviceKey,
              'Authorization': `Bearer ${serviceKey}`,
              'Content-Type': 'application/json'
            },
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

      // 3. Update public.profiles
      const patchBody = {
        updated_at: new Date().toISOString()
      };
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

      let sbRes = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'apikey': serviceKey,
          'Authorization': `Bearer ${serviceKey}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=representation'
        },
        body: JSON.stringify(patchBody)
      });

      if (!sbRes.ok) {
        const errText = await sbRes.text();
        return res.status(sbRes.status).json({ success: false, error: errText });
      }

      const updated = await sbRes.json();
      const updatedUser = updated[0] || {};
      if (is_verified !== undefined) {
        updatedUser.is_verified = Boolean(is_verified);
        updatedUser.verification_status = verification_status || (is_verified ? 'verified' : 'pending');
      }
      return res.status(200).json({ success: true, user: updatedUser });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message || 'Error updating user' });
    }
  }

  // DELETE: Permanently delete user from Supabase Auth & Profiles (Admin Only)
  if (req.method === 'DELETE') {
    if (!isAuthorizedAdmin()) {
      return res.status(401).json({ success: false, error: 'Unauthorized: Administrator access required' });
    }

    try {
      let bodyData = req.body;
      if (typeof bodyData === 'string') {
        try { bodyData = JSON.parse(bodyData); } catch (e) {}
      }
      const id = bodyData?.id || req.query?.id;
      const email = bodyData?.email || req.query?.email;

      if (!id && !email) {
        return res.status(400).json({ success: false, error: 'User ID or email is required for deletion' });
      }

      let resolvedUserId = (id && id.length > 20) ? id : null;
      if (!resolvedUserId && email) {
        try {
          const lRes = await fetch(`${supabaseUrl}/rest/v1/profiles?email=eq.${encodeURIComponent(email)}&select=id`, {
            headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
          });
          if (lRes.ok) {
            const lRows = await lRes.json();
            if (lRows && lRows[0] && lRows[0].id) resolvedUserId = lRows[0].id;
          }
        } catch (lErr) {}
      }

      // 1. Delete from Supabase Auth Admin
      if (resolvedUserId) {
        try {
          await fetch(`${supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(resolvedUserId)}`, {
            method: 'DELETE',
            headers: {
              'apikey': serviceKey,
              'Authorization': `Bearer ${serviceKey}`
            }
          });
        } catch (authErr) {
          console.warn('Supabase auth user delete notice:', authErr);
        }
      }

      // 2. Delete from public.profiles
      try {
        const pQuery = resolvedUserId ? `id=eq.${encodeURIComponent(resolvedUserId)}` : (email ? `email=eq.${encodeURIComponent(email)}` : `id=eq.${encodeURIComponent(id)}`);
        await fetch(`${supabaseUrl}/rest/v1/profiles?${pQuery}`, {
          method: 'DELETE',
          headers: {
            'apikey': serviceKey,
            'Authorization': `Bearer ${serviceKey}`
          }
        });
      } catch (pErr) {
        console.warn('Supabase profile delete notice:', pErr);
      }

      // 3. Clean up related transactions
      if (resolvedUserId || id) {
        try {
          const txTarget = resolvedUserId || id;
          await fetch(`${supabaseUrl}/rest/v1/transactions?user_id=eq.${encodeURIComponent(txTarget)}`, {
            method: 'DELETE',
            headers: {
              'apikey': serviceKey,
              'Authorization': `Bearer ${serviceKey}`
            }
          });
        } catch (txErr) {}
      }

      // 4. Update centralized database tombstone in system_wallets
      try {
        await mutatePlatformState({ url: supabaseUrl, serviceKey }, (current) => {
          if (!Array.isArray(current.deletedUsers)) current.deletedUsers = [];
          [id, id && String(id).toLowerCase(), email && email.toLowerCase()].forEach((v) => {
            if (v && !current.deletedUsers.includes(v)) current.deletedUsers.push(v);
          });
        });
      } catch (tErr) {
        console.warn('Tombstone database update notice:', tErr);
      }

      return res.status(200).json({ success: true, deletedId: id, deletedEmail: email });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message || 'Error deleting user' });
    }
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
}
