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

async function send({ to, subject, text, html }, env = process.env) {
  if (!env.SMTP_HOST) {
    console.info(`[email] SMTP not configured. Would send "${subject}" to ${to}:\n${text}`);
    return { sent: false, reason: 'smtp-not-configured' };
  }
  let nodemailer;
  try {
    nodemailer = (await import('nodemailer')).default;
  } catch (err) {
    console.error('[email] nodemailer is not installed:', err.message);
    return { sent: false, reason: 'nodemailer-missing' };
  }
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || 587),
    secure: String(env.SMTP_SECURE || '').toLowerCase() === 'true',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined
  });
  await transport.sendMail({
    from: env.SMTP_FROM || 'Valterra Capital <no-reply@valterracapitals.com>',
    to,
    subject,
    text,
    html
  });
  return { sent: true };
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
