import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getUserByEmail } from '../../../../server/store.js';
import { createToken, invalidateToken } from '../../../../lib/user.js';
import { sendVerificationEmail } from '../../../../lib/email.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const RESEND_WINDOW_MS = 60 * 1000;

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const email = String(body.email || '').trim().toLowerCase();

  if (!email) {
    return NextResponse.json({ success: false, error: 'Email is required.' }, { status: 400 });
  }

  try {
    const user = await getUserByEmail(db, email);
    if (!user || user.is_verified === true) {
      // Answer the same way so the endpoint cannot be used to enumerate accounts.
      return NextResponse.json({ success: true });
    }

    // Rate limit: one confirmation email per minute per account.
    const recent = await db.query(
      'SELECT created_at FROM email_verifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1',
      [user.id]
    ).catch(() => ({ rows: [] }));
    const lastAt = recent.rows[0]?.created_at ? new Date(recent.rows[0].created_at).getTime() : 0;
    if (lastAt && Date.now() - lastAt < RESEND_WINDOW_MS) {
      return NextResponse.json(
        { success: false, error: 'Please wait a minute before requesting another confirmation email.' },
        { status: 429 }
      );
    }

    const { token } = await createToken(db, 'email_verifications', user.id, DAY_MS);
    const mail = await sendVerificationEmail({
      to: user.email,
      name: user.full_name,
      token,
      requestOrigin: request.headers.get('origin') || new URL(request.url).origin
    });

    if (!mail.sent) {
      console.error(`[resend-verification] email NOT SENT (${mail.reason || 'failed'}: ${mail.error || 'no detail'}) to ${user.email}`);
      // Burn the just-created token: its created_at otherwise locks the user
      // out of resending for a minute after a send that never happened.
      await invalidateToken(db, 'email_verifications', token).catch(() => {});
      return NextResponse.json(
        { success: false, error: 'We could not send the confirmation email right now. Please try again in a minute.' },
        { status: 502 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[resend-verification]', err.message);
    return NextResponse.json(
      { success: false, error: 'We could not send the confirmation email right now. Please try again in a minute.' },
      { status: 500 }
    );
  }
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
