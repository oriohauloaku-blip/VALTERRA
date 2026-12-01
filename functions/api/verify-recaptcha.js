// Cloudflare Pages Function: /api/verify-recaptcha
// Verifies a Google reCAPTCHA v3 token. See server/recaptcha.js.

import { handleVerifyRecaptcha } from '../../server/recaptcha.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

export async function onRequestPost(context) {
  const body = await context.request.json().catch(() => ({}));
  const result = await handleVerifyRecaptcha({
    token: body && body.token,
    remoteip: context.request.headers.get('CF-Connecting-IP'),
    env: context.env || {}
  });
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS }
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}
