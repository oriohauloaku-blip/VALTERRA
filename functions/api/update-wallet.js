// Cloudflare Pages Function: /api/update-wallet
// Delegates to shared handler in server/wallet.js.

import { handleUpdateWallet } from '../../server/wallet.js';

async function run(context) {
  const { request } = context;
  const body = await request.json().catch(() => ({}));
  const result = await handleUpdateWallet({
    method: request.method,
    authorization: request.headers.get('Authorization'),
    body,
    env: context.env || {}
  });

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store'
    }
  });
}

export const onRequestPost = run;
export const onRequestPatch = run;

export async function onRequestOptions() {
  return new Response(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-admin-token'
    }
  });
}
