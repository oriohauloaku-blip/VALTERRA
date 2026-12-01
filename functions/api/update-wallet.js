// Cloudflare Pages Function: /api/update-wallet
// Securely updates cryptocurrency deposit addresses and QR codes in Supabase system_wallets using server-side credentials.

export async function onRequestOptions() {
  return new Response(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization,x-admin-token'
    }
  });
}

import { guardAdminOnly } from '../../server/core.js';

// Administrators only.
export async function onRequestPost(context) {
  return handleGuardedUpdate(context);
}

export async function onRequestPatch(context) {
  return handleGuardedUpdate(context);
}

async function handleGuardedUpdate(context) {
  const { request } = context;
  const gate = await guardAdminOnly({ authorization: request.headers.get('Authorization'), env: context.env || {} });
  if (!gate.ok) {
    return new Response(JSON.stringify(gate.body), { status: gate.status, headers: { 'Content-Type': 'application/json' } });
  }
  const body = await request.json().catch(() => ({}));
  if (String((body && body.symbol) || '').toUpperCase() === 'PLATFORM_STATE') {
    return new Response(JSON.stringify({ success: false, error: 'Use /api/platform-state for platform state' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  const forwarded = new Request(request.url, { method: request.method, headers: request.headers, body: JSON.stringify(body || {}) });
  return legacyPost(Object.assign({}, context, { request: forwarded }));
}

async function legacyPost(context) {
  try {
    const authHeader = context.request.headers.get('authorization') || context.request.headers.get('x-admin-token') || '';
    if (!authHeader || (!authHeader.toLowerCase().includes('bearer') && !authHeader.toLowerCase().includes('valterra_adm'))) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Unauthorized: Administrator authentication required to update payment rails'
      }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
      });
    }

    const body = await context.request.json();
    const { symbol, address, network, qr_image_url } = body || {};

    if (!symbol) {
      return new Response(JSON.stringify({
        success: false,
        error: 'Missing currency symbol (e.g. BTC, ETH)'
      }), {
        status: 400,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    const supabaseUrl = context.env?.VITE_SUPABASE_URL || 'https://tnqckqezqbumqdriwcsx.supabase.co';
    const serviceKey = context.env?.SUPABASE_SERVICE_ROLE_KEY;

    const patchBody = {
      updated_at: new Date().toISOString()
    };
    if (address !== undefined) patchBody.address = address;
    if (network !== undefined) patchBody.network = network;
    if (qr_image_url !== undefined) patchBody.qr_image_url = qr_image_url;

    const sbRes = await fetch(`${supabaseUrl}/rest/v1/system_wallets?symbol=eq.${encodeURIComponent(symbol)}`, {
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
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        }
      });
    }

    const updatedData = await sbRes.json();
    return new Response(JSON.stringify({
      success: true,
      wallet: updatedData[0] || null
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      }
    });
  } catch (err) {
    return new Response(JSON.stringify({
      success: false,
      error: err.message || 'Internal server error updating system wallet'
    }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      }
    });
  }
}
