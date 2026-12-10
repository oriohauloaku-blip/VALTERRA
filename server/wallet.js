// Shared handler for /api/update-wallet across Next.js App Router and
// Cloudflare Pages Functions.

import { guardAdminOnly, getServerConfig } from './core.js';
import { updateWallet } from './store.js';

/**
 * Update a cryptocurrency deposit wallet row in `system_wallets` (admin-only).
 */
export async function handleUpdateWallet({
  method,
  authorization,
  body = {},
  env = {},
  db = null,
 request = null
}) {
  const upperMethod = String(method || 'GET').toUpperCase();
  if (upperMethod !== 'POST' && upperMethod !== 'PATCH') {
    return { status: 405, body: { success: false, error: 'Method not allowed' } };
  }

  const gate = await guardAdminOnly({ authorization, env, db, request });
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
    const cfg = getServerConfig(env, gate.db);
    const patch = {};
    if (address !== undefined) patch.address = address;
    if (network !== undefined) patch.network = network;
    if (qr_image_url !== undefined) patch.qr_image_url = qr_image_url;

    const wallet = await updateWallet(cfg.db, String(symbol).toUpperCase(), patch);
    if (!wallet) {
      return { status: 404, body: { success: false, error: `Wallet ${symbol} not found` } };
    }
    return { status: 200, body: { success: true, wallet } };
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
