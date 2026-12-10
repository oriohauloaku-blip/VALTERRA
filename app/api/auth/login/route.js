import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { verifyPassword, createSession, setSessionCookie } from '../../../../lib/auth.js';
import { getUserByEmail } from '../../../../server/store.js';
import { publicUser } from '../../../../lib/user.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!email || !password) {
    return NextResponse.json({ success: false, error: 'Email and password are required' }, { status: 400 });
  }

  const user = await getUserByEmail(db, email);
  if (!user || !user.password_hash) {
    return NextResponse.json({ success: false, error: 'Invalid email or password' }, { status: 401 });
  }

  const ok = await verifyPassword(password, user.password_hash);
  if (!ok) {
    return NextResponse.json({ success: false, error: 'Invalid email or password' }, { status: 401 });
  }

  if (user.status === 'suspended') {
    return NextResponse.json({ success: false, error: 'This account is suspended. Contact compliance.' }, { status: 403 });
  }

  if (user.is_verified !== true) {
    return NextResponse.json(
      {
        success: false,
        code: 'email_not_verified',
        error: 'Please verify your email address before signing in.',
        user: publicUser(user)
      },
      { status: 403 }
    );
  }

  const { token, expiresAt } = await createSession(db, user.id, {
    userAgent: request.headers.get('user-agent') || '',
    ip: request.headers.get('x-forwarded-for') || ''
  });

  const response = NextResponse.json({
    success: true,
    user: publicUser(user),
    profile: publicUser(user),
    token,
    expires_at: expiresAt
  });
  return setSessionCookie(response, token, expiresAt);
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
