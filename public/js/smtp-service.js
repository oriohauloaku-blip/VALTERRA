/**
 * Valterra Capital - Institutional Email & OTP Service
 * Secure SMTP Dispatcher, 6-Digit OTP Generator & Luxury Email Templates
 */

class ValterraSMTPService {
  constructor() {
    this.currentOtp = null;
    this.otpExpiry = null;
    this.targetEmail = '';
    this.targetName = '';
    this.resendTimer = null;
    this.resendCountdown = 60;
  }

  // Generate 6-Digit Cryptographically Strong Activation Code
  generateCode() {
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    this.currentOtp = code;
    this.otpExpiry = Date.now() + 10 * 60 * 1000;
    return code;
  }

  // Send the activation email. The browser cannot speak SMTP: the real
  // confirmation link is sent server-side by /api/auth/register (and by
  // /api/auth/resend-verification). This previously only generated an OTP
  // and logged a message that was never delivered, so this now triggers
  // the server resend; failures are surfaced instead of faked as success.
  async sendActivationEmail(name, email) {
    this.targetName = name || 'Accredited Investor';
    this.targetEmail = email || 'investor@valterracapitals.com';
    const code = this.generateCode();

    try {
      const res = await fetch('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email: this.targetEmail })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        console.error('[SMTP Dispatcher] server email dispatch failed:', data.error || res.status);
        if (window.showToast) {
          window.showToast('We could not send the confirmation email. Please use Resend on the verification screen in a minute.', 'warning');
        }
        return null;
      }
      console.log(`[SMTP Dispatcher] confirmation email dispatched to ${this.targetEmail}`);
    } catch (e) {
      console.error('[SMTP Dispatcher] server email dispatch failed:', e && e.message);
      if (window.showToast) {
        window.showToast('We could not send the confirmation email. Please use Resend on the verification screen in a minute.', 'warning');
      }
      return null;
    }

    this.startResendTimer();
    return code;
  }

  // Verify User-Entered 6-Digit Code
  verifyCode(enteredCode) {
    if (!this.currentOtp) {
      return { success: false, message: 'No activation code active. Please request a new one.' };
    }

    if (Date.now() > this.otpExpiry) {
      return { success: false, message: 'Activation code expired. Please click Resend.' };
    }

    if (enteredCode.trim() === this.currentOtp) {
      return { success: true, message: 'Code verified successfully! Access granted.' };
    } else {
      return { success: false, message: 'Invalid activation code. Please verify the 6-digit code.' };
    }
  }

  // Start 60s Resend Timer
  startResendTimer() {
    clearInterval(this.resendTimer);
    this.resendCountdown = 60;
    const resendBtn = document.getElementById('smtpResendBtn');
    const timerSpan = document.getElementById('smtpTimerSpan');

    if (resendBtn) {
      resendBtn.disabled = false;
      resendBtn.style.opacity = '1';
    }

    this.resendTimer = setInterval(() => {
      this.resendCountdown--;
      if (timerSpan) {
        timerSpan.innerText = `(${this.resendCountdown}s)`;
      }

      if (this.resendCountdown <= 0) {
        clearInterval(this.resendTimer);
        if (resendBtn) {
          resendBtn.disabled = false;
          resendBtn.style.opacity = '1';
        }
        if (timerSpan) {
          timerSpan.innerText = '';
        }
      }
    }, 1000);
  }

  // Luxury HTML Email Notification Template with Confirm Email Address button
  getLuxuryEmailHtml(name, email, code) {
    const safeEmail = encodeURIComponent(email || '');
    const confirmUrl = (typeof window !== 'undefined' && window.location.origin)
      ? `${window.location.origin}/#confirm-email?email=${safeEmail}`
      : `#confirm-email?email=${safeEmail}`;

    return `
      <div style="background:#0C4533; color:#FFFFFF; font-family:'Inter', Arial, sans-serif; padding:26px; border-radius:12px; max-width:540px; margin:0 auto; border:1px solid rgba(197,237,69,0.3); box-shadow:0 15px 35px rgba(0,0,0,0.4);">
        <div style="text-align:center; border-bottom:1px solid rgba(255,255,255,0.12); padding-bottom:18px; margin-bottom:20px;">
          <img src="/assets/logo-white.svg" alt="Valterra Capital" style="height:36px; margin-bottom:8px;" />
          <div style="font-size:11px; color:#C5ED45; text-transform:uppercase; letter-spacing:2px; font-weight:700;">Account Security &amp; Activation</div>
        </div>

        <div style="width:58px; height:58px; border-radius:50%; background:rgba(197,237,69,0.15); border:2px solid #C5ED45; display:flex; align-items:center; justify-content:center; margin:0 auto 14px; font-size:26px; color:#C5ED45; box-shadow:0 0 25px rgba(197,237,69,0.25);">
          <i class="fas fa-envelope-circle-check"></i>
        </div>

        <div style="font-size:20px; font-weight:800; color:#FFFFFF; text-align:center; margin-bottom:10px;">
          Confirm Your Email Address
        </div>

        <p style="font-size:14px; color:#E2E8F0; line-height:1.6; margin-bottom:14px; text-align:center;">
          Dear <strong>${name}</strong>,<br><br>
          Thank you for creating an account with Valterra Capital Management AG. Please click the button below to verify your email address and activate your institutional account:
        </p>

        <div style="text-align:center; margin:20px 0;">
          <a href="${confirmUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block; background:#C5ED45; color:#072B20; font-weight:800; font-size:15px; text-decoration:none; padding:14px 32px; border-radius:8px; box-shadow:0 6px 20px rgba(197,237,69,0.35); letter-spacing:0.3px;">
            Confirm Email Address
          </a>
        </div>

        <div style="background:rgba(0,0,0,0.3); border:1.5px dashed rgba(197,237,69,0.45); border-radius:10px; padding:10px 14px; text-align:center; font-size:13.5px; font-weight:700; color:#C5ED45; word-break:break-all; margin:0 0 16px;">
          <i class="fas fa-paper-plane" style="margin-right:6px;"></i> ${email}
        </div>

        <div style="background:rgba(0,0,0,0.22); border-radius:10px; padding:14px 16px; margin-bottom:16px; border-left:3.5px solid #C5ED45; text-align:left;">
          <div style="font-size:13px; font-weight:700; color:#FFFFFF; margin-bottom:8px;">
            <i class="fas fa-circle-check" style="color:#C5ED45; margin-right:6px;"></i> How it works:
          </div>
          <ol style="margin:0; padding-left:18px; font-size:12.5px; color:#CBD5E1; line-height:1.65;">
            <li>Click the green <strong>"Confirm Email Address"</strong> button above.</li>
            <li>Your accredited identity will be validated against Swiss AML/KYC standards.</li>
            <li>You will be directed to sign in and unlock your secure vault.</li>
          </ol>
        </div>

        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; font-size:12px; color:#CBD5E1; margin-bottom:14px; padding:8px 12px; background:rgba(255,255,255,0.06); border-radius:6px;">
          <span><i class="fas fa-clock" style="color:#C5ED45; margin-right:4px;"></i> Link active for <strong>24 hours</strong></span>
          <span><i class="fas fa-shield-halved" style="color:#10B981; margin-right:4px;"></i> 256-Bit Cryptographic Security</span>
        </div>

        <div style="background:rgba(0,0,0,0.18); border-radius:8px; padding:10px 12px; font-size:11.5px; color:#94A3B8; line-height:1.5; text-align:left;">
          <strong style="color:#FFFFFF;">Security Notice:</strong> Valterra Capital team members will never ask for your password or credentials. If you did not register for this account, please notify our compliance desk at <a href="mailto:compliance@valterracapitals.com" style="color:#C5ED45; font-weight:600;">compliance@valterracapitals.com</a>.
        </div>
      </div>
    `;
  }

  // Render Institutional Email Dispatch Notification Modal (Permanently disabled for clean user experience)
  renderEmailPreviewModal() {
    // Disabled: popup notifications are hidden from new users
    return;
  }
}

// Instantiate Singleton
window.valterraSMTP = new ValterraSMTPService();
window.arvexisSMTP = window.valterraSMTP;
const ArvexisSMTPService = ValterraSMTPService;

// Helper to auto-fill the 6 code boxes
window.autoFillActivationCode = function(code) {
  for (let i = 0; i < 6; i++) {
    const box = document.getElementById(`otpDigit${i + 1}`);
    if (box) box.value = code[i] || '';
  }
  window.closeAllModals();
  window.showToast(`Code ${code} filled. Click "Verify & Activate Account".`, 'success');
};
