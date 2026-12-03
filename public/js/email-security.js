/**
 * Valterra Capital - Institutional Email Security & Anti-Fraud Verification Engine
 * Protects account registration against disposable, temporary, placeholder, and invalid emails.
 */

(function () {
  'use strict';

  const DISPOSABLE_DOMAINS = new Set([
    'mailinator.com', 'mailinator.net', 'mailin8r.com', 'suremail.info', 'spamherelots.com',
    'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'tempmail.net', 'tempmailaddress.com', 'tempmail.plus',
    '10minutemail.com', '10minutemail.net', '10minutemail.org', '10minmail.com',
    'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamail.biz', 'guerrillamailblock.com',
    'grr.la', 'sharklasers.com', 'pokemail.net', 'spam4.me',
    'yopmail.com', 'yopmail.fr', 'yopmail.net', 'cool.fr.nf', 'jetable.fr.nf', 'nospam.ze.tc', 'nomail.xl.cx',
    'trashmail.com', 'trashmail.net', 'trashmail.me', 'trashmail.org', 'trashmail.ws',
    'dispostable.com', 'maildrop.cc', 'inboxkitten.com', 'throwawaymail.com', 'burnermail.io',
    'getairmail.com', 'fakemailgenerator.com', 'emailondeck.com', 'nada.ltd', 'getnada.com', 'dropmail.me',
    'mohmal.com', 'crazymailing.com', 'mytemp.email', 'generator.email', 'tempail.com',
    'armyspy.com', 'cuvox.de', 'dayrep.com', 'fleckens.hu', 'gustr.com', 'jourrapide.com', 'rhyta.com',
    'superrito.com', 'teleworm.us', 'einrot.com', 'trbvm.com', 'chacuo.net', '0-mail.com', 'zillamail.com',
    'fakeinbox.com', 'disposablemail.com', 'tempinbox.com', 'trashymail.com', 'mytempemail.com', 'spamfree24.org',
    'spambox.us', 'mailcatch.com', 'mailnull.com', 'mintemail.com', 'test.com', 'example.com', 'example.org',
    'example.net', 'fake.com', 'fakeemail.com', 'temp.com', 'spam.com', 'sample.com', 'dummy.com', 'invalid.com',
    'nowhere.com', 'asdf.com', 'qwerty.com', 'xyz.com', 'testing.com'
  ]);

  const BLOCKED_USERNAMES = new Set([
    'test', 'testing', 'fake', 'dummy', 'sample', 'asdf', 'asdfgh', 'qwerty', '123', '1234', '12345',
    'admin', 'administrator', 'root', 'noreply', 'no-reply', 'temp', 'spam', 'random', 'null', 'void'
  ]);

  window.valterraEmailSecurity = {
    /**
     * Synchronously checks syntax, placeholder usernames, and disposable domain blocklist.
     */
    quickCheck(email) {
      const clean = String(email || '').trim().toLowerCase();
      if (!clean) {
        return { valid: false, reason: 'Please enter your institutional email address.' };
      }

      const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
      if (!emailRegex.test(clean) || clean.length > 254 || clean.includes('..')) {
        return { valid: false, reason: 'Invalid email format. Please check for typos.' };
      }

      const parts = clean.split('@');
      if (parts.length !== 2) {
        return { valid: false, reason: 'Invalid email address structure.' };
      }

      const [username, domain] = parts;

      const COMMON_TRUSTED_DOMAINS = new Set([
        'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com', 'hotmail.com',
        'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com'
      ]);

      if (DISPOSABLE_DOMAINS.has(domain)) {
        return {
          valid: false,
          reason: `Temporary or throwaway emails (@${domain}) are blocked for institutional security.`
        };
      }

      if (!COMMON_TRUSTED_DOMAINS.has(domain) && (BLOCKED_USERNAMES.has(username) || /^([a-z0-9])\1{3,}$/.test(username))) {
        return {
          valid: false,
          reason: 'Test or placeholder email addresses are strictly rejected. Please use your real email.'
        };
      }

      // Check minimum TLD length
      const tld = domain.split('.').pop();
      if (!tld || tld.length < 2 || /^\d+$/.test(tld)) {
        return { valid: false, reason: 'The email domain has an invalid top-level domain.' };
      }

      return { valid: true, email: clean, domain };
    },

    /**
     * Performs full multi-layer validation including live DNS MX record resolution.
     */
    async verifyEmail(email) {
      // 1. Client-side quick filter
      const quick = this.quickCheck(email);
      if (!quick.valid) return quick;

      const { email: cleanEmail, domain } = quick;

      const COMMON_TRUSTED = new Set([
        'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'outlook.com', 'hotmail.com',
        'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com'
      ]);
      if (COMMON_TRUSTED.has(domain)) {
        return { valid: true, email: cleanEmail };
      }

      const fetchWithTimeout = async (url, options = {}, timeoutMs = 4500) => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
          return await fetch(url, controller ? { ...options, signal: controller.signal } : options);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      // 2. Try serverless backend verification endpoint
      try {
        const res = await fetchWithTimeout('/api/verify-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: cleanEmail })
        }, 4500);

        if (res.ok) {
          const data = await res.json();
          if (!data.valid) {
            return { valid: false, reason: data.reason || 'This email domain is not authorized.' };
          }
          return { valid: true, email: cleanEmail };
        }
      } catch (err) {
        // Fallback to direct DNS-over-HTTPS
      }

      // 3. Fallback: Direct DNS-over-HTTPS to verify live MX servers exist
      try {
        const dohUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`;
        const dohRes = await fetchWithTimeout(dohUrl, {
          headers: { 'accept': 'application/dns-json' }
        }, 4500);

        if (dohRes.ok) {
          const dohData = await dohRes.json();
          const hasMx = dohData.Status === 0 && Array.isArray(dohData.Answer) && dohData.Answer.length > 0;
          if (!hasMx) {
            return {
              valid: false,
              reason: `The domain @${domain} has no active mail exchange (MX) servers and cannot receive emails.`
            };
          }
        }
      } catch (e) {
        // Allow pass if DNS service is unreachable
      }

      return { valid: true, email: cleanEmail };
    }
  };

})();
