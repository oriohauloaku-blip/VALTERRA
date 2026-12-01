// Vercel Serverless Function: /api/update-wallet
// Securely updates cryptocurrency deposit addresses and QR codes in Supabase system_wallets using server-side credentials.

import { guardAdminOnly } from '../server/core.js';

export default async function handler(req, res) {
  if (req.method !== 'OPTIONS') {
    const gate = await guardAdminOnly({ authorization: req.headers.authorization, env: process.env });
    if (!gate.ok) {
      return res.status(gate.status).json(gate.body);
    }
    const sym = String((req.body && req.body.symbol) || '').toUpperCase();
    if (sym === 'PLATFORM_STATE') {
      return res.status(400).json({ success: false, error: 'Use /api/platform-state for platform state' });
    }
  }
  return legacyHandler(req, res);
}

async function legacyHandler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,POST,PUT');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, x-admin-token'
  );

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'POST' && req.method !== 'PATCH') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  // Authorization check: only authorized administrators can modify deposit rails
  const authHeader = req.headers['authorization'] || req.headers['x-admin-token'] || '';
  if (!authHeader || (!authHeader.toLowerCase().includes('bearer') && !authHeader.toLowerCase().includes('valterra_adm'))) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Administrator authentication required to update payment rails' });
  }

  try {
    const { symbol, address, network, qr_image_url } = req.body || {};

    if (!symbol) {
      return res.status(400).json({ success: false, error: 'Missing currency symbol (e.g. BTC, ETH)' });
    }

    const supabaseUrl = process.env.VITE_SUPABASE_URL || 'https://tnqckqezqbumqdriwcsx.supabase.co';
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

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
      return res.status(sbRes.status).json({ success: false, error: errText });
    }

    const updatedData = await sbRes.json();
    return res.status(200).json({
      success: true,
      wallet: updatedData[0] || null
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Internal server error updating system wallet'
    });
  }
}
