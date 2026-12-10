const DEFAULT_RECAPTCHA_SITE_KEY = '6Lep0TEuAAAAAKe1isyIBLB7sRayzg_xZeWe6K9f';

/**
 * Resolve public (browser-safe) environment config for Next.js.
 *
 * Only values that are safe to ship to the browser belong here. Database
 * credentials and SMTP passwords stay server-side.
 */
export function getPublicEnv(env = typeof process !== 'undefined' ? process.env : {}) {
  const source = env || {};
  const recaptchaSiteKey = String(
    source.NEXT_PUBLIC_RECAPTCHA_SITE_KEY ||
      source.VITE_RECAPTCHA_SITE_KEY ||
      DEFAULT_RECAPTCHA_SITE_KEY
  ).trim();
  const appUrl = String(source.NEXT_PUBLIC_APP_URL || source.APP_URL || '').trim().replace(/\/+$/, '');
  return { recaptchaSiteKey, appUrl };
}
