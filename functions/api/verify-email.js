// Cloudflare Pages Function: /api/verify-email
// Validates email legitimacy (MX/disposable check) and manages live Supabase email verification state.

import { handleVerifyEmail } from '../../server/verify-email.js';

export async function onRequestPost(context) {
  const { request } = context;
  const body = await request.json().catch(() => ({}));
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams.entries());

  const result = await handleVerifyEmail({
    method: 'POST',
    authorization: request.headers.get('Authorization'),
    body,
    query,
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

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const query = Object.fromEntries(url.searchParams.entries());
  const result = await handleVerifyEmail({
    method: 'GET',
    body: {},
    query,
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

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
