import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getUserByEmail } from '../../../../server/store.js';
import { createToken, invalidateToken } from '../../../../lib/user.js';
import { sendPasswordResetEmail } from '../../../../lib/email.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const HOUR_MS = 60 * 60 * 1000;

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const email = String(body.email || '').trim().toLowerCase();

  if (email) {
    try {
      const user = await getUserByEmail(db, email);
      if (user) {
        const { token } = await createToken(db, 'password_resets', user.id, HOUR_MS);
        const mail = await sendPasswordResetEmail({ to: user.email, name: user.full_name, token, requestOrigin: request.headers.get('origin') || new URL(request.url).origin });
        if (!mail.sent) {
          console.error(`[forgot-password] reset email NOT SENT (${mail.reason || 'failed'}: ${mail.error || 'no detail'}) to ${user.email}`);
          await invalidateToken(db, 'password_resets', token).catch(() => {});
        }
      }
    } catch (err) {
      console.error('[forgot-password]', err.message);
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
