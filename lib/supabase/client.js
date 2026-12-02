import { createBrowserClient } from '@supabase/ssr';
import { getPublicEnv } from '../env.js';

/**
 * Browser Supabase client using @supabase/ssr for React client components.
 */
export function createClient() {
  const { supabaseUrl, supabasePublishableKey } = getPublicEnv();
  return createBrowserClient(supabaseUrl, supabasePublishableKey);
}
