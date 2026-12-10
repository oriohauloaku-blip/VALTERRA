import { handlePlatformState } from '../../../server/core.js';
import { jsonApiResponse, optionsApiResponse, safeReadJson } from '../../../lib/api-utils.js';
import { bearerFromRequest } from '../../../lib/auth.js';

export const dynamic = 'force-dynamic';

async function dispatch(request, needsBody = false) {
  const body = needsBody ? await safeReadJson(request) : undefined;
  const result = await handlePlatformState({
    method: request.method,
    authorization: bearerFromRequest(request),
    body,
    env: process.env,
request
  });
  return jsonApiResponse(result.body, result.status);
}

export async function GET(request) {
  return dispatch(request, false);
}

export async function POST(request) {
  return dispatch(request, true);
}

export async function OPTIONS() {
  return optionsApiResponse('GET, POST, OPTIONS');
}
