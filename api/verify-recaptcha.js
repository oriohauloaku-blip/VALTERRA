// Vercel Serverless Function: /api/verify-recaptcha
// Verifies a Google reCAPTCHA v3 token. See server/recaptcha.js.

import { handleVerifyRecaptcha } from '../server/recaptcha.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }

  const result = await handleVerifyRecaptcha({
    token: body && body.token,
    remoteip: req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.socket?.remoteAddress,
    env: process.env
  });
  return res.status(result.status).json(result.body);
}
