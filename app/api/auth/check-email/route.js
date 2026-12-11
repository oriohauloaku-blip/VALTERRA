import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getUserByEmail } from '../../../../server/store.js';

export const dynamic = 'force-dynamic';

// Pre-submit duplicate check for the signup form: lets the UI show the
// "This email already exists" notice while typing, before a full
// registration attempt. Registration itself still enforces uniqueness.
export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const email = String(body.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return NextResponse.json({ success: false, exists: false, error: 'A valid email is required' }, { status: 400 });
  }
  const existing = await getUserByEmail(db, email).catch(() => null);
  return NextResponse.json({ success: true, exists: Boolean(existing), email });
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
