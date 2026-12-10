import { NextResponse } from 'next/server';

/**
 * Next.js 16 proxy (formerly middleware).
 *
 * Sessions are opaque tokens stored in PostgreSQL and validated by the API
 * routes, so there is no token to refresh here. The proxy only adds a
 * per-request nonce-free pass-through and keeps the matcher that excludes
 * static assets and API routes.
 */
export async function proxy(request) {
  return NextResponse.next({ request });
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|api/|assets/|css/|js/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'
  ]
};
