// Transactional email for verification and password reset.
//
// Uses SMTP when SMTP_HOST is configured (nodemailer is imported lazily so the
// app still boots without it). When SMTP is not configured the message is
// logged instead of sent, which keeps local development usable.

function appUrl(env = process.env) {
  return String(env.APP_URL || env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function verificationLink(token, env = process.env) {
  return `${appUrl(env)}/api/auth/verify-email?token=${encodeURIComponent(token)}`;
}

export function passwordResetLink(token, env = process.env) {
  // The sign-in view picks the token up and asks for a new password.
  return `${appUrl(env)}/signin?reset_token=${encodeURIComponent(token)}`;
}

// True when outbound mail is actually deliverable (host + credentials).
export function isEmailConfigured(env = process.env) {
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
}

function fromAddress(env = process.env) {
  return env.SMTP_FROM || env.SMTP_USER || 'Valterra Capital <no-reply@valterracapitals.com>';
}

async function createTransport(env = process.env) {
  const nodemailer = (await import('nodemailer')).default;
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || 587),
    secure: String(env.SMTP_SECURE || '').toLowerCase() === 'true',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000
  });
}

// Used by scripts/check-email.mjs to prove the credentials work.
export async function verifyEmailTransport(env = process.env) {
  if (!isEmailConfigured(env)) {
    return { ok: false, reason: 'smtp-not-configured' };
  }
  const transport = await createTransport(env);
  await transport.verify();
  return { ok: true };
}

async function send({ to, subject, text, html }, env = process.env) {
  if (!isEmailConfigured(env)) {
    console.error(
      `[email] NOT SENT — SMTP is not configured (need SMTP_HOST, SMTP_USER, SMTP_PASS). ` +
      `"${subject}" to ${to} was dropped.`
    );
    console.info(`[email] Would send "${subject}" to ${to}:\n${text}`);
    return { sent: false, reason: 'smtp-not-configured' };
  }
  let transport;
  try {
    transport = await createTransport(env);
  } catch (err) {
    console.error('[email] nodemailer is not installed:', err.message);
    return { sent: false, reason: 'nodemailer-missing' };
  }
  try {
    const info = await transport.sendMail({
      from: fromAddress(env),
      to,
      subject,
      text,
      html
    });
    console.info(`[email] sent "${subject}" to ${to} (id ${info.messageId})`);
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error(`[email] send failed for ${to}: ${err.message}`);
    return { sent: false, reason: 'send-failed', error: err.message };
  }
}

export function sendVerificationEmail({ to, name, token }, env = process.env) {
  const link = verificationLink(token, env);
  return send({
    to,
    subject: 'Confirm your Valterra Capital email address',
    text: `Hello ${name || 'Investor'},\n\nConfirm your email address to activate your account:\n${link}\n\nThis link expires in 24 hours.`,
    html: `<p>Hello ${name || 'Investor'},</p><p>Confirm your email address to activate your account:</p><p><a href="${link}">Confirm Email Address</a></p><p>This link expires in 24 hours.</p>`
  }, env);
}

export function sendPasswordResetEmail({ to, name, token }, env = process.env) {
  const link = passwordResetLink(token, env);
  return send({
    to,
    subject: 'Reset your Valterra Capital password',
    text: `Hello ${name || 'Investor'},\n\nReset your password here:\n${link}\n\nThis link expires in 1 hour. If you did not request this, ignore this email.`,
    html: `<p>Hello ${name || 'Investor'},</p><p>Reset your password here:</p><p><a href="${link}">Reset Password</a></p><p>This link expires in 1 hour. If you did not request this, ignore this email.</p>`
  }, env);
}
