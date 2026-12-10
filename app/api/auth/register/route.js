import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { hashPassword } from '../../../../lib/auth.js';
import { createUser, getUserByEmail } from '../../../../server/store.js';
import { publicUser, randomReferralCode, createToken } from '../../../../lib/user.js';
import { sendVerificationEmail } from '../../../../lib/email.js';
import { validateEmailMx } from '../../../../server/verify-email.js';

export const dynamic = 'force-dynamic';

const DAY_MS = 24 * 60 * 60 * 1000;

export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch (e) {}

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const fullName = String(body.full_name || body.fullName || '').trim();
  const phone = String(body.phone || '').trim();
  const selectedPlan = String(body.selected_plan || body.selectedPlan || 'Standard Investor').trim();
  const referralCode = String(body.referral_code || body.referralCode || '').trim();

  if (!email) {
    return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json({ success: false, error: 'A password of at least 8 characters is required' }, { status: 400 });
  }

  const mx = await validateEmailMx({ email });
  if (!mx.body.valid) {
    return NextResponse.json({ success: false, error: mx.body.reason || 'Invalid email address' }, { status: 400 });
  }

  const existing = await getUserByEmail(db, email);
  if (existing) {
    return NextResponse.json(
      { success: false, error: 'An account with this email address already exists. Please log in.' },
      { status: 409 }
    );
  }

  let user;
  try {
    user = await createUser(db, {
      email,
      password_hash: await hashPassword(password),
      full_name: fullName || email.split('@')[0],
      phone,
      selected_plan: selectedPlan,
      tier: selectedPlan,
      referral_code: randomReferralCode(),
      referred_by: referralCode || null,
      is_verified: false,
      verification_status: 'pending',
      status: 'pending'
    });
  } catch (err) {
    return NextResponse.json({ success: false, error: err.message || 'Could not create the account' }, { status: 500 });
  }

  try {
    const { token } = await createToken(db, 'email_verifications', user.id, DAY_MS);
    const mailResult = await sendVerificationEmail({ to: user.email, name: user.full_name, token });
    if (!mailResult.sent) {
      console.error(`[register] confirmation email NOT SENT (${mailResult.reason || 'failed'}) to ${user.email}`);
    }
  } catch (err) {
    console.error('[register] could not send verification email:', err.message);
  }

  return NextResponse.json(
    { success: true, user: publicUser(user), verification_required: true },
    { status: 201 }
  );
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
