import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { hashPassword, deleteAllSessions } from '../../../../lib/auth.js';
import { consumeToken } from '../../../../lib/user.js';
import { updateUser } from '../../../../server/store.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const token = String(body.token || '');
  const password = String(body.password || '');

  if (password.length < 8) {
    return NextResponse.json({ success: false, error: 'A password of at least 8 characters is required' }, { status: 400 });
  }

  const userId = await consumeToken(db, 'password_resets', token).catch(() => null);
  if (!userId) {
    return NextResponse.json({ success: false, error: 'This reset link is invalid or has expired.' }, { status: 400 });
  }

  await updateUser(db, userId, { password_hash: await hashPassword(password) });
  await deleteAllSessions(db, userId).catch(() => {});

  return NextResponse.json({ success: true });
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
