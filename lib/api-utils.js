import { NextResponse } from 'next/server';

const DEFAULT_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store'
};

export function jsonApiResponse(body, status = 200, extraHeaders = {}) {
  return NextResponse.json(body, {
    status,
    headers: Object.assign({}, DEFAULT_CORS, extraHeaders)
  });
}

export function optionsApiResponse(methods = 'GET, POST, OPTIONS', extraHeaders = {}) {
  return new NextResponse(null, {
    status: 204,
    headers: Object.assign(
      {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': methods,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-admin-token'
      },
      extraHeaders
    )
  });
}

export async function safeReadJson(request) {
  try {
    const text = await request.text();
    if (!text) return {};
    return JSON.parse(text);
  } catch (e) {
    return {};
  }
}
