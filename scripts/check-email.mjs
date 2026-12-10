// Verifies outbound email (Hostinger SMTP) end to end.
//
//   npm run check:email                 # connect + auth only
//   npm run check:email -- you@mail.com # also send a real test message
//
// Exits non-zero when SMTP is unconfigured or the credentials are rejected.

import { isEmailConfigured, verifyEmailTransport, sendVerificationEmail } from '../lib/email.js';

const to = process.argv[2];
const env = process.env;

console.log('SMTP_HOST :', env.SMTP_HOST || '(unset)');
console.log('SMTP_PORT :', env.SMTP_PORT || '(default 587)');
console.log('SMTP_SECURE:', env.SMTP_SECURE || '(default false)');
console.log('SMTP_USER :', env.SMTP_USER || '(unset)');
console.log('SMTP_PASS :', env.SMTP_PASS ? `set (${env.SMTP_PASS.length} chars)` : '(unset)');
console.log('SMTP_FROM :', env.SMTP_FROM || '(falls back to SMTP_USER)');
console.log('APP_URL   :', env.APP_URL || '(unset)');

if (!isEmailConfigured(env)) {
  console.error('\nFAIL: SMTP is not configured. Set SMTP_HOST, SMTP_USER and SMTP_PASS in .env (and in Vercel).');
  process.exit(1);
}

try {
  await verifyEmailTransport(env);
  console.log('\nOK: SMTP connection and credentials accepted.');
} catch (err) {
  console.error(`\nFAIL: SMTP verify failed — ${err.message}`);
  process.exit(1);
}

if (to) {
  const result = await sendVerificationEmail({ to, name: 'Test Recipient', token: 'test-token-not-valid' }, env);
  if (!result.sent) {
    console.error(`\nFAIL: test message not sent (${result.reason}${result.error ? `: ${result.error}` : ''})`);
    process.exit(1);
  }
  console.log(`OK: test message sent to ${to} (id ${result.messageId}). Check the inbox and spam folder.`);
} else {
  console.log('Tip: pass an address to send a real test message — npm run check:email -- you@example.com');
}
