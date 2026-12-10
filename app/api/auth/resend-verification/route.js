import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getUserByEmail } from '../../../../server/store.js';
import { createToken } from '../../../../lib/user.js';
import { sendVerificationEmail } from '../../../../lib/email.js';

export const dynamic = 'force-dynamic';

const DAY_MS = 24 * 60 * 60 * 1000;

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const email = String(body.email || '').trim().toLowerCase();

  // Always answer the same way so the endpoint cannot be used to enumerate accounts.
  if (email) {
    try {
      const user = await getUserByEmail(db, email);
      if (user && user.is_verified !== true) {
        const { token } = await createToken(db, 'email_verifications', user.id, DAY_MS);
        await sendVerificationEmail({ to: user.email, name: user.full_name, token });
      }
    } catch (err) {
      console.error('[resend-verification]', err.message);
    }
  }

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
