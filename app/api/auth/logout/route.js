import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { deleteSession, tokenFromRequest, clearSessionCookie } from '../../../../lib/auth.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const token = tokenFromRequest(request);
  if (token) {
    await deleteSession(db, token).catch(() => {});
  }
  const response = NextResponse.json({ success: true });
  return clearSessionCookie(response);
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
