// Cloudflare Pages Function: /api/admin-users
// Delegates to shared handler in server/admin-users.js.

import { handleAdminUsers } from '../../server/admin-users.js';

const CORS_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store'
};

async function run(context) {
  const { request } = context;
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams.entries());
  const body = await request.json().catch(() => ({}));

  const result = await handleAdminUsers({
    method: request.method,
    authorization: request.headers.get('Authorization'),
    query,
    body,
    env: context.env || {}
  });

  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: CORS_HEADERS
  });
}

export const onRequestGet = run;
export const onRequestPatch = run;
export const onRequestPost = run;
export const onRequestDelete = run;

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
