import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getCallerFromRequest } from '../../../../lib/auth.js';
import { getUserById } from '../../../../server/store.js';
import { publicUser } from '../../../../lib/user.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const caller = await getCallerFromRequest(request, db);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  const user = await getUserById(db, caller.id);
  if (!user) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  return NextResponse.json({ success: true, user: publicUser(user), profile: publicUser(user) });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
