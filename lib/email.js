// Transactional email for verification and password reset.
//
// Uses SMTP when SMTP_HOST is configured (nodemailer is imported lazily so the
// app still boots without it). When SMTP is not configured the message is
// logged instead of sent, which keeps local development usable.

function appUrl(env = process.env) {
  return String(env.APP_URL || env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

// Base used for *outbound* links. APP_URL is the server-truth origin, but a
// local run may point it at the production host; in that case prefer the
// request's own origin so a dev signup still links back to localhost.
export function outboundBaseUrl(env = process.env, requestOrigin) {
  const configured = appUrl(env);
  if (requestOrigin) {
    try {
      const configuredHost = new URL(configured).hostname;
      const requestHost = new URL(requestOrigin).hostname;
      if (configuredHost !== requestHost && (requestHost === 'localhost' || requestHost === '127.0.0.1')) {
        return String(requestOrigin).replace(/\/+$/, '');
      }
    } catch (e) {}
  }
  return configured;
}

export function verificationLink(token, env = process.env, requestOrigin) {
  return `${outboundBaseUrl(env, requestOrigin)}/api/auth/verify-email?token=${encodeURIComponent(token)}`;
}

export function passwordResetLink(token, env = process.env, requestOrigin) {
  // The sign-in view picks the token up and asks for a new password.
  return `${outboundBaseUrl(env, requestOrigin)}/signin?reset_token=${encodeURIComponent(token)}`;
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
    // Accepted for delivery is not delivered: Gmail/Outlook silently junk
    // unauthenticated-domain mail (SPF ~all, no DKIM record). Surface the
    // disposition so production logs show what Hostinger actually did.
    const accepted = Array.isArray(info.accepted) ? info.accepted : [];
    const rejected = Array.isArray(info.rejected) ? info.rejected : [];
    const pending = Array.isArray(info.pending) ? info.pending : [];
    console.info(
      `[email] sent "${subject}" to ${to} (id ${info.messageId}) ` +
      `accepted=${accepted.join(',') || '-'} rejected=${rejected.join(',') || '-'} pending=${pending.length}`
    );
    if (accepted.length === 0) {
      return { sent: false, reason: 'not-accepted', messageId: info.messageId, error: 'SMTP server accepted no recipients' };
    }
    return { sent: true, messageId: info.messageId, accepted, rejected, pending };
  } catch (err) {
    console.error(`[email] send failed for ${to}: ${err.message}`);
    return { sent: false, reason: 'send-failed', error: err.message };
  }
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Shared shell for transactional mail: dark institutional card, lime CTA.
function emailShell({ heading, body, ctaLabel, ctaHref, footer }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0; padding:0; background:#04150F;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#04150F; padding:32px 16px;">
<tr>
<td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px; background:#082E22; border:1px solid rgba(197,237,69,0.22); border-radius:16px; padding:36px 32px; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
<tr>
<td style="padding-bottom:24px; font-size:13px; letter-spacing:0.18em; text-transform:uppercase; color:#C5ED45; font-weight:700;">Valterra Capital</td>
</tr>
<tr>
<td style="padding-bottom:14px; font-size:24px; line-height:1.3; color:#FFFFFF; font-weight:700;">${escapeHtml(heading)}</td>
</tr>
<tr>
<td style="padding-bottom:28px; font-size:15px; line-height:1.65; color:#94A3B8;">${body}</td>
</tr>
<tr>
<td style="padding-bottom:28px;">
<a href="${ctaHref}" style="display:inline-block; background:#C5ED45; color:#04150F; font-size:15px; font-weight:700; text-decoration:none; padding:14px 28px; border-radius:10px;">${escapeHtml(ctaLabel)}</a>
</td>
</tr>
<tr>
<td style="padding-top:22px; border-top:1px solid rgba(255,255,255,0.08); font-size:12px; line-height:1.6; color:#64748B;">${footer}</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>`;
}

export function sendVerificationEmail({ to, name, token, requestOrigin }, env = process.env) {
  const link = verificationLink(token, env, requestOrigin);
  const heading = 'Confirm your email address';
  const body = 'Follow the link below to confirm this email address and finish signing up.';
  return send({
    to,
    subject: heading,
    text: `${heading}\n\n${body}\n\n${link}\n\nThis link expires in 24 hours. If you did not sign up for Valterra Capital, you can ignore this email.`,
    html: emailShell({
      heading,
      body: escapeHtml(body),
      ctaLabel: 'Confirm email address',
      ctaHref: link,
      footer: 'This link expires in 24 hours. If you did not sign up for Valterra Capital, you can ignore this email.'
    })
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
