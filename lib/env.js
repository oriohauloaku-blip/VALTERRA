const DEFAULT_SUPABASE_URL = 'https://nhindofyuxoyojanqrib.supabase.co';
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_vkKHDjxRNwKAVL4cjD_QMw_-IE29npr';
const DEFAULT_RECAPTCHA_SITE_KEY = '6Lep0TEuAAAAAKe1isyIBLB7sRayzg_xZeWe6K9f';

function sanitizeUrl(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/+$/, '');
}

/**
 * Resolve public Supabase & reCAPTCHA environment config for both Next.js and legacy env names.
 */
export function getPublicEnv(env = typeof process !== 'undefined' ? process.env : {}) {
  const source = env || {};
  const supabaseUrl = sanitizeUrl(
    source.NEXT_PUBLIC_SUPABASE_URL ||
      source.VITE_SUPABASE_URL ||
      source.SUPABASE_URL ||
      DEFAULT_SUPABASE_URL
  );
  const supabasePublishableKey = String(
    source.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      source.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      source.VITE_SUPABASE_ANON_KEY ||
      DEFAULT_SUPABASE_PUBLISHABLE_KEY
  ).trim();
  const recaptchaSiteKey = String(
    source.NEXT_PUBLIC_RECAPTCHA_SITE_KEY ||
      source.VITE_RECAPTCHA_SITE_KEY ||
      DEFAULT_RECAPTCHA_SITE_KEY
  ).trim();

  return {
    supabaseUrl,
    supabasePublishableKey,
    recaptchaSiteKey
  };
}
