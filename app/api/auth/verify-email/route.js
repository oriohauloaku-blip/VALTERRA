import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { consumeToken } from '../../../../lib/user.js';
import { getUserById, updateUser } from '../../../../server/store.js';

export const dynamic = 'force-dynamic';

async function confirm(token) {
  const userId = await consumeToken(db, 'email_verifications', token);
  if (!userId) return null;
  const user = await getUserById(db, userId);
  if (!user) return null;
  const status = ['pending', 'pending review', ''].includes(String(user.status || '').toLowerCase())
    ? 'active'
    : user.status;
  return updateUser(db, userId, {
    is_verified: true,
    verification_status: 'verified',
    status
  });
}

export async function GET(request) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') || '';
  const user = await confirm(token).catch(() => null);
  if (!user) {
    return NextResponse.redirect(new URL('/signin?error=invalid_token', url.origin));
  }
  const target = new URL('/signin', url.origin);
  target.searchParams.set('verified', '1');
  if (user.email) target.searchParams.set('email', user.email);
  return NextResponse.redirect(target);
}

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const user = await confirm(String(body.token || '')).catch(() => null);
  if (!user) {
    return NextResponse.json({ success: false, error: 'This verification link is invalid or has expired.' }, { status: 400 });
  }
  return NextResponse.json({ success: true, verified: true, email: user.email });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
