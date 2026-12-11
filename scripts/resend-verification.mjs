// One-off operator tool: send a fresh verification email to an existing
// unverified account using the local .env SMTP credentials.
//
// npm run resend:verification -- user@example.com
// (or: node --env-file=.env scripts/resend-verification.mjs user@example.com)

import { db } from '../lib/db.js';
import { getUserByEmail } from '../server/store.js';
import { createToken, invalidateToken } from '../lib/user.js';
import { sendVerificationEmail, verifyEmailTransport } from '../lib/email.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const email = String(process.argv[2] || '').trim().toLowerCase();
const origin = String(process.argv[3] || process.env.APP_URL || 'https://www.valterracapitals.com').replace(/\/+$/, '');

if (!email) {
  console.error('Usage: node --env-file=.env scripts/resend-verification.mjs <email> [origin]');
  process.exit(1);
}

const verify = await verifyEmailTransport();
if (!verify.ok) {
  console.error(`FAIL: SMTP not usable (${verify.reason}: ${verify.error || 'no detail'})`);
  process.exit(1);
}
console.log('SMTP verified.');

const user = await getUserByEmail(db, email);
if (!user) {
  console.error(`FAIL: no account for ${email}`);
  process.exit(1);
}
if (user.is_verified === true) {
  console.log(`OK: ${email} is already verified; nothing to send.`);
  process.exit(0);
}

const { token } = await createToken(db, 'email_verifications', user.id, DAY_MS);
const mail = await sendVerificationEmail({
  to: user.email,
  name: user.full_name,
  token,
  requestOrigin: origin
});

if (!mail.sent) {
  await invalidateToken(db, 'email_verifications', token).catch(() => {});
  console.error(`FAIL: email not sent (${mail.reason}: ${mail.error || 'no detail'})`);
  process.exit(1);
}

console.log(`OK: verification email sent to ${user.email} (id ${mail.messageId}, accepted=${(mail.accepted || []).join(',') || '-'})`);
console.log('The user can click the link in that email to finish verifying.');
process.exit(0);
