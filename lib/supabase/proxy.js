import { createServerClient } from '@supabase/ssr';
import { NextResponse } from 'next/server';
import { getPublicEnv } from '../env.js';

/**
 * Refresh any active Supabase SSR session cookies safely without blocking public routes.
 */
export async function updateSession(request) {
  let supabaseResponse = NextResponse.next({ request });

  try {
    const hasSupabaseSessionCookie = request.cookies.getAll().some(
      (cookie) => cookie && cookie.name && cookie.name.startsWith('sb-')
    );
    if (!hasSupabaseSessionCookie) {
      return supabaseResponse;
    }

    const { supabaseUrl, supabasePublishableKey } = getPublicEnv(process.env);
    if (!supabaseUrl || !supabasePublishableKey) {
      return supabaseResponse;
    }

    const supabase = createServerClient(supabaseUrl, supabasePublishableKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        }
      }
    });

    await supabase.auth.getUser();
  } catch (err) {
    // Non-blocking: allow client-rendered auth & public pages to continue even if Auth refresh fails
  }

  return supabaseResponse;
}
