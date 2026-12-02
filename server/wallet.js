// Shared handler for /api/update-wallet across Next.js App Router and Cloudflare Pages Functions.

import { guardAdminOnly, getServerConfig } from './core.js';

/**
 * Update a cryptocurrency deposit wallet row in Supabase `system_wallets` (admin-only).
 */
export async function handleUpdateWallet({
  method,
  authorization,
  body = {},
  env = {},
  fetchImpl = fetch
}) {
  const upperMethod = String(method || 'GET').toUpperCase();
  if (upperMethod !== 'POST' && upperMethod !== 'PATCH') {
    return { status: 405, body: { success: false, error: 'Method not allowed' } };
  }

  const gate = await guardAdminOnly({ authorization, env, fetchImpl });
  if (!gate.ok) {
    return { status: gate.status, body: gate.body };
  }

  const { symbol, address, network, qr_image_url } = body || {};
  if (String(symbol || '').toUpperCase() === 'PLATFORM_STATE') {
    return { status: 400, body: { success: false, error: 'Use /api/platform-state for platform state' } };
  }
  if (!symbol) {
    return { status: 400, body: { success: false, error: 'Missing currency symbol (e.g. BTC, ETH)' } };
  }

  try {
    const cfg = getServerConfig(env);
    const patchBody = { updated_at: new Date().toISOString() };
    if (address !== undefined) patchBody.address = address;
    if (network !== undefined) patchBody.network = network;
    if (qr_image_url !== undefined) patchBody.qr_image_url = qr_image_url;

    const sbRes = await fetchImpl(
      `${cfg.url}/rest/v1/system_wallets?symbol=eq.${encodeURIComponent(symbol)}`,
      {
        method: 'PATCH',
        headers: {
          apikey: cfg.serviceKey,
          Authorization: `Bearer ${cfg.serviceKey}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation'
        },
        body: JSON.stringify(patchBody)
      }
    );

    if (!sbRes.ok) {
      const errText = await sbRes.text();
      return { status: sbRes.status, body: { success: false, error: errText } };
    }

    const updatedData = await sbRes.json();
    return {
      status: 200,
      body: {
        success: true,
        wallet: (Array.isArray(updatedData) && updatedData[0]) || null
      }
    };
  } catch (err) {
    return {
      status: err && err.status ? err.status : 500,
      body: {
        success: false,
        error: (err && err.message) || 'Internal server error updating system wallet'
      }
    };
  }
}
