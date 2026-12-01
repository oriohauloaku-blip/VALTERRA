// Vercel Serverless Function: /api/platform-state
// Authenticated, per-record access to the shared PLATFORM_STATE (deposits, withdrawals,
// investments, ledger, verification, tombstones). See server/core.js.

import { handlePlatformState } from '../server/core.js';

export default async function handler(req, res) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }

  const result = await handlePlatformState({
    method: req.method,
    authorization: req.headers.authorization,
    body,
    env: process.env
  });

  res.setHeader('Cache-Control', 'no-store');
  return res.status(result.status).json(result.body);
}
