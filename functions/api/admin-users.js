// Cloudflare Pages Function: /api/admin-users
// Securely retrieves, updates, and permanently deletes registered investor accounts from Supabase using the service role key.

import { guardAdminUsers, mutatePlatformState } from '../../server/core.js';

// Every request is authenticated first (see server/core.js authorizeAdminUsersRequest).
// The legacy handlers below receive a rebuilt request carrying only the allowed body.
function guarded(legacy) {
  return async function (context) {
    const { request } = context;
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const raw = hasBody ? await request.json().catch(() => ({})) : undefined;
    const gate = await guardAdminUsers({
      method: request.method,
      authorization: request.headers.get('Authorization'),
      body: raw,
      env: context.env || {}
    });
    if (!gate.ok) {
      return new Response(JSON.stringify(gate.body), {
        status: gate.status,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    const forwarded = new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: hasBody ? JSON.stringify(gate.body || {}) : undefined
    });
    return legacy(Object.assign({}, context, { request: forwarded }));
  };
}

export const onRequestGet = guarded(legacyGet);
export const onRequestPatch = guarded(legacyPatch);
export const onRequestPost = guarded(legacyPost);
export const onRequestDelete = guarded(legacyDelete);


async function legacyGet(context) {
  try {
    const supabaseUrl = context.env?.VITE_SUPABASE_URL || 'https://tnqckqezqbumqdriwcsx.supabase.co';
    const serviceKey = context.env?.SUPABASE_SERVICE_ROLE_KEY;

    const sbRes = await fetch(`${supabaseUrl}/rest/v1/profiles?select=*&order=created_at.desc`, {
      headers: {
        'apikey': serviceKey,
        'Authorization': `Bearer ${serviceKey}`,
        'Content-Type': 'application/json'
      }
    });

    if (!sbRes.ok) {
      const errText = await sbRes.text();
      return new Response(JSON.stringify({ success: false, error: errText }), {
        status: sbRes.status,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    const profiles = await sbRes.json();
    return new Response(JSON.stringify({ success: true, users: profiles }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message || 'Error fetching users' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });
  }
}

async function legacyPatch(context) {
  try {
    const supabaseUrl = context.env?.VITE_SUPABASE_URL || 'https://tnqckqezqbumqdriwcsx.supabase.co';
    const serviceKey = context.env?.SUPABASE_SERVICE_ROLE_KEY;

    const body = await context.request.json().catch(() => ({}));
    const { id, email, full_name, phone, balance, liquid_usd, profit_val, gold_balance_grams, selected_plan, tier, status, is_verified, verification_status } = body || {};

    if (!id) {
      return new Response(JSON.stringify({ success: false, error: 'User ID is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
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
        console.warn('Sync verification to PLATFORM_STATE notice:', vErr);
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

    const sbRes = await fetch(`${supabaseUrl}/rest/v1/profiles?id=eq.${encodeURIComponent(id)}`, {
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
      return new Response(JSON.stringify({ success: false, error: errText }), {
        status: sbRes.status,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    const updated = await sbRes.json();
    const updatedUser = updated[0] || {};
    if (is_verified !== undefined) {
      updatedUser.is_verified = Boolean(is_verified);
      updatedUser.verification_status = verification_status || (is_verified ? 'verified' : 'pending');
    }
    return new Response(JSON.stringify({ success: true, user: updatedUser }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message || 'Error updating user' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });
  }
}

async function legacyPost(context) {
  try {
    const supabaseUrl = context.env?.VITE_SUPABASE_URL || 'https://tnqckqezqbumqdriwcsx.supabase.co';
    const serviceKey = context.env?.SUPABASE_SERVICE_ROLE_KEY;

    const body = await context.request.json().catch(() => ({}));
    const { action, id, email, full_name, phone, tier, selected_plan, balance, password, status, is_verified, verification_status } = body || {};

    // Pending Action Queue handlers (admin-only, pre-verified by guardAdminUsers)
    if (action === 'get_pending_queue') {
      const qRes = await fetch(`${supabaseUrl}/rest/v1/pending_action_queue?select=*&order=created_at.desc`, {
        headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
      });
      const queue = qRes.ok ? await qRes.json().catch(() => []) : [];
      return new Response(JSON.stringify({ success: true, queue: Array.isArray(queue) ? queue : [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    if (action === 'sync_pending_queue') {
      const { items } = body || {};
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
      return new Response(JSON.stringify({ success: true, message: 'Queue synchronized' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    if (action === 'reset_pending_queue') {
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
      return new Response(JSON.stringify({ success: true, message: 'Pending Action Queue reset successfully' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    if (action === 'delete_pending_queue_item') {
      if (id) {
        await fetch(`${supabaseUrl}/rest/v1/pending_action_queue?id=eq.${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { 'apikey': serviceKey, 'Authorization': `Bearer ${serviceKey}` }
        });
      }
      return new Response(JSON.stringify({ success: true, deletedId: id || null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    // Branch A: Create new user
    if (action === 'create' || (!id && email)) {
      if (!email) {
        return new Response(JSON.stringify({ success: false, error: 'Email is required to create an account' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }

      const planName = tier || selected_plan || 'Standard Investor';
      const userPass = password || 'ValterraInvestor2026!';
      const isVerBool = is_verified === true;
      const verStatusStr = verification_status || (isVerBool ? 'verified' : 'pending');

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
        return new Response(JSON.stringify({ success: false, error: errMsg }), {
          status: authRes.status,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }

      const authData = await authRes.json();
      const newUserId = authData.id;

      await new Promise(r => setTimeout(r, 400));

      // Sync verification to persistent PLATFORM_STATE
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
      });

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

      return new Response(JSON.stringify({ success: true, user: profile || authData }), {
        status: 201,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    // Branch B: Delegate to Patch
    return legacyPatch(context);
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message || 'Error processing request' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });
  }
}

async function legacyDelete(context) {
  try {
    const supabaseUrl = context.env?.VITE_SUPABASE_URL || 'https://tnqckqezqbumqdriwcsx.supabase.co';
    const serviceKey = context.env?.SUPABASE_SERVICE_ROLE_KEY;

    const url = new URL(context.request.url);
    let id = url.searchParams.get('id');
    let email = url.searchParams.get('email');
    if (!id && !email) {
      const body = await context.request.json().catch(() => ({}));
      id = body?.id;
      email = body?.email;
    }

    if (!id && !email) {
      return new Response(JSON.stringify({ success: false, error: 'User ID or email is required for deletion' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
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

    // 3. Clean up transactions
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

    return new Response(JSON.stringify({ success: true, deletedId: id, deletedEmail: email }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: err.message || 'Error deleting user' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
