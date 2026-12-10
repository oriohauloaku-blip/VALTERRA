import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getCallerFromRequest, verifyPassword, hashPassword, deleteAllSessions } from '../../../../lib/auth.js';
import { getUserById, updateUser } from '../../../../server/store.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const caller = await getCallerFromRequest(request, db);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  let body = {};
  try { body = await request.json(); } catch (e) {}
  const currentPassword = String(body.current_password || body.currentPassword || '');
  const newPassword = String(body.new_password || body.newPassword || body.password || '');

  if (newPassword.length < 8) {
    return NextResponse.json({ success: false, error: 'A password of at least 8 characters is required' }, { status: 400 });
  }

  const user = await getUserById(db, caller.id);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  // No-password accounts (e.g. admin-created) may set one here.
  if (user.password_hash) {
    const ok = await verifyPassword(currentPassword, user.password_hash);
    if (!ok) {
      return NextResponse.json({ success: false, error: 'Current password is incorrect' }, { status: 403 });
    }
  }

  await updateUser(db, caller.id, { password_hash: await hashPassword(newPassword) });
  await deleteAllSessions(db, caller.id).catch(() => {});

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
