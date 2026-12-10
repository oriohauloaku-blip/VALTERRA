import { NextResponse } from 'next/server';
import { db } from '../../../lib/db.js';
import { getCallerFromRequest } from '../../../lib/auth.js';
import { getUserById, updateUser } from '../../../server/store.js';
import { publicUser } from '../../../lib/user.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const caller = await getCallerFromRequest(request, db).catch(() => null);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  const user = await getUserById(db, caller.id);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  return NextResponse.json({ success: true, profile: publicUser(user) });
}

export async function PATCH(request) {
  const caller = await getCallerFromRequest(request, db).catch(() => null);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  let body = {};
  try { body = await request.json(); } catch (e) {}

  const patch = {};
  if (body.full_name !== undefined) patch.full_name = body.full_name;
  if (body.phone !== undefined) patch.phone = body.phone;

  const user = await updateUser(db, caller.id, patch);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  return NextResponse.json({ success: true, profile: publicUser(user) });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
