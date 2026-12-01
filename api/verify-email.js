// Vercel Serverless Function: /api/verify-email
// Validates email legitimacy (MX/disposable check) and manages live Supabase email verification state.

import { handleVerifyEmail } from '../server/verify-email.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }

  const result = await handleVerifyEmail({
    method: req.method,
    authorization: req.headers.authorization,
    body,
    query: req.query,
    env: process.env
  });

  return res.status(result.status).json(result.body);
}
