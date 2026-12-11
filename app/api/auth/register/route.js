import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { hashPassword } from '../../../../lib/auth.js';
import { createUser, getUserByEmail, deleteUser } from '../../../../server/store.js';
import { publicUser, randomReferralCode, createToken, invalidateToken } from '../../../../lib/user.js';
import { sendVerificationEmail } from '../../../../lib/email.js';
import { validateEmailMx } from '../../../../server/verify-email.js';
import { neonSignUp } from '../../../../lib/neon-auth.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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
      { success: false, code: 'email_exists', email, error: 'This email already exists. Please sign in.' },
      { status: 409 }
    );
  }

  // Create the identity in Neon Auth first so the account exists in
  // neon_auth.user as well as the app users table (one identity, one password).
  // Neon Auth sends its own confirmation email when email verification is on.
  const neon = await neonSignUp({
    email,
    password,
    name: fullName || email.split('@')[0],
    origin: request.headers.get('origin') || process.env.APP_URL || undefined
  });
  const neonOriginRejected = neon.code === 'INVALID_ORIGIN';
  if (!neon.ok && !neon.unavailable && !neonOriginRejected) {
    const duplicate = neon.code === 'USER_ALREADY_EXISTS' || neon.status === 422 || neon.status === 409;
    return NextResponse.json(
      { success: false, ...(duplicate ? { code: 'email_exists', email } : {}), error: duplicate ? 'This email already exists. Please sign in.' : (neon.message || 'Could not create the account') },
      { status: duplicate ? 409 : 400 }
    );
  }
  if (neon.unavailable || neonOriginRejected) {
    console.error('[register] Neon Auth sign-up skipped — creating local-only account:', neon.message || neon.code || 'unreachable');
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
      is_verified: neon.ok && neon.user?.emailVerified === true,
      verification_status: neon.ok && neon.user?.emailVerified === true ? 'verified' : 'pending',
      status: neon.ok && neon.user?.emailVerified === true ? 'active' : 'pending'
    });
  } catch (err) {
    // Unique-violation race: another registration created the row first.
    if (err && (err.code === '23505' || /duplicate|unique/i.test(String(err.message || '')))) {
      return NextResponse.json(
        { success: false, code: 'email_exists', email, error: 'This email already exists. Please sign in.' },
        { status: 409 }
      );
    }
    return NextResponse.json({ success: false, error: err.message || 'Could not create the account' }, { status: 500 });
  }

  // Always send the app verification email for unverified accounts. Neon Auth
  // creates the identity, but the confirmation link this app verifies must come
  // from email_verifications; relying on Neon alone left signups with no email.
  try {
    if (!user.is_verified) {
      const { token } = await createToken(db, 'email_verifications', user.id, DAY_MS);
      const mailResult = await sendVerificationEmail({ to: user.email, name: user.full_name, token, requestOrigin: request.headers.get('origin') || new URL(request.url).origin });
      if (!mailResult.sent) {
        console.error(`[register] confirmation email NOT SENT (${mailResult.reason || 'failed'}: ${mailResult.error || 'no detail'}) to ${user.email}`);
        await invalidateToken(db, 'email_verifications', token).catch(() => {});
        // Roll back the just-created app account so the user is not stranded
        // on a verification screen for an email that never arrived, and can
        // simply register again once mail works.
        await deleteUser(db, user.id).catch((e) => console.error('[register] rollback delete failed:', e.message));
        return NextResponse.json(
          { success: false, code: 'email_send_failed', error: 'We could not send the confirmation email, so your account was not created. Please try again in a minute.' },
          { status: 502 }
        );
      }
    }
  } catch (err) {
    console.error('[register] could not send verification email:', err.message);
    await deleteUser(db, user.id).catch((e) => console.error('[register] rollback delete failed:', e.message));
    return NextResponse.json(
      { success: false, code: 'email_send_failed', error: 'We could not send the confirmation email, so your account was not created. Please try again in a minute.' },
      { status: 502 }
    );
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
