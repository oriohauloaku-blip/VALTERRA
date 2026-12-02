import { handleVerifyRecaptcha } from '../../../server/recaptcha.js';
import { jsonApiResponse, optionsApiResponse, safeReadJson } from '../../../lib/api-utils.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const body = await safeReadJson(request);
  const forwarded = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || '';
  const result = await handleVerifyRecaptcha({
    token: body && body.token,
    remoteip: forwarded,
    env: process.env
  });
  return jsonApiResponse(result.body, result.status);
}

export async function OPTIONS() {
  return optionsApiResponse('POST, OPTIONS');
}
