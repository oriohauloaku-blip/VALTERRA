import { handleUpdateWallet } from '../../../server/wallet.js';
import { jsonApiResponse, optionsApiResponse, safeReadJson } from '../../../lib/api-utils.js';
import { bearerFromRequest } from '../../../lib/auth.js';

export const dynamic = 'force-dynamic';

async function dispatch(request) {
  const body = await safeReadJson(request);
  const result = await handleUpdateWallet({
    method: request.method,
    authorization: bearerFromRequest(request),
    body,
    env: process.env,
    request
  });
  return jsonApiResponse(result.body, result.status);
}

export async function POST(request) {
  return dispatch(request);
}

export async function PATCH(request) {
  return dispatch(request);
}

export async function OPTIONS() {
  return optionsApiResponse('GET, POST, PATCH, OPTIONS');
}
