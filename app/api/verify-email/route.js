import { handleVerifyEmail } from '../../../server/verify-email.js';
import { jsonApiResponse, optionsApiResponse, safeReadJson } from '../../../lib/api-utils.js';
import { bearerFromRequest } from '../../../lib/auth.js';

export const dynamic = 'force-dynamic';

async function dispatch(request, needsBody = false) {
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams.entries());
  const body = needsBody ? await safeReadJson(request) : {};
  const result = await handleVerifyEmail({
    method: request.method,
    authorization: bearerFromRequest(request),
    body,
    query,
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
