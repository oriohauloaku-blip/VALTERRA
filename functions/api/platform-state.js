// Cloudflare Pages Function: /api/platform-state
// Authenticated, per-record access to the shared PLATFORM_STATE (deposits, withdrawals,
// investments, ledger, verification, tombstones). See server/core.js.

import { handlePlatformState } from '../../server/core.js';

async function respond(context) {
  const { request } = context;
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : undefined;

  const result = await handlePlatformState({
    method: request.method,
    authorization: request.headers.get('Authorization'),
    body,
    env: context.env || {}
  });

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

export const onRequestGet = respond;
export const onRequestPost = respond;
