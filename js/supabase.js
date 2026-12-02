/**
 * =====================================================================
 * VALTERRA CAPITAL | SUPABASE CONNECTION CLIENT
 * =====================================================================
 * Establishes and exports the active Supabase connection.
 * Reads environment variables from Vite (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)
 * or runtime window injection.
 * =====================================================================
 */

const sanitizeUrl = (u) => {
  return (u || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
};

const getEnvVar = (key, fallback = '') => {
  if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env[key]) {
    return import.meta.env[key];
  }
  if (typeof window !== 'undefined') {
    if (key === 'VITE_SUPABASE_URL' && (window.ENV_SUPABASE_URL || window.NEXT_PUBLIC_SUPABASE_URL)) {
      return window.ENV_SUPABASE_URL || window.NEXT_PUBLIC_SUPABASE_URL;
    }
    if (key === 'VITE_SUPABASE_ANON_KEY' && (window.ENV_SUPABASE_ANON_KEY || window.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)) {
      return window.ENV_SUPABASE_ANON_KEY || window.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    }
    if (window.SUPABASE_CONFIG) {
      if (key === 'VITE_SUPABASE_URL' && window.SUPABASE_CONFIG.url) return window.SUPABASE_CONFIG.url;
      if (key === 'VITE_SUPABASE_ANON_KEY' && window.SUPABASE_CONFIG.anonKey) return window.SUPABASE_CONFIG.anonKey;
    }
  }
  return fallback;
};

export const supabaseUrl = sanitizeUrl(
  getEnvVar('NEXT_PUBLIC_SUPABASE_URL') ||
  getEnvVar('VITE_SUPABASE_URL', 'https://nhindofyuxoyojanqrib.supabase.co')
);
export const supabaseAnonKey =
  getEnvVar('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY') ||
  getEnvVar('VITE_SUPABASE_ANON_KEY', 'sb_publishable_vkKHDjxRNwKAVL4cjD_QMw_-IE29npr');

let clientInstance = null;

export function getSupabase() {
  if (clientInstance) return clientInstance;

  const rawUrl = supabaseUrl || (typeof window !== 'undefined' ? window.ENV_SUPABASE_URL : '');
  const url = sanitizeUrl(rawUrl);
  const key = supabaseAnonKey || (typeof window !== 'undefined' ? window.ENV_SUPABASE_ANON_KEY : '');

  if (!url || !key || url.includes('your-project-id') || key.includes('your-anon-key')) {
    console.info('ℹ️ Supabase credentials pending configuration.');
    return null;
  }

  const createClientFn = (typeof window !== 'undefined' && window.supabase && window.supabase.createClient)
    ? window.supabase.createClient
    : null;

  if (!createClientFn) {
    console.warn('⚠️ Supabase JS SDK not detected in environment.');
    return null;
  }

  try {
    clientInstance = createClientFn(url, key, {
      auth: {
        persistSession: true,
        storage: (typeof window !== 'undefined' && window.sessionStorage) ? window.sessionStorage : undefined,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    console.log('⚡ Connected to Supabase project:', url);
    return clientInstance;
  } catch (err) {
    console.error('❌ Failed to establish Supabase connection:', err);
    return null;
  }
}

export const supabase = getSupabase();

// Expose on window for vanilla JS scripts
if (typeof window !== 'undefined') {
  window.supabaseConnection = {
    getSupabase,
    supabaseUrl,
    supabaseAnonKey,
  };
}

export default supabase;
