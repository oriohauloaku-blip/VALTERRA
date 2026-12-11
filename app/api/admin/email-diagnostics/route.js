import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getCallerFromRequest } from '../../../../lib/auth.js';
import { HttpError, requireAdmin } from '../../../../lib/http.js';
import { smtpDiagnostics, verifyEmailTransport } from '../../../../lib/email.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function json(body, status = 200) {
  return NextResponse.json(body, { status });
}

export async function GET(request) {
  try {
    const caller = requireAdmin(await getCallerFromRequest(request, db));
    const diagnostics = smtpDiagnostics();
    const verification = diagnostics.configured ? await verifyEmailTransport() : null;
    const configured = verification ? verification.ok === true : false;
    const status = configured ? 200 : 503;
    return json(
      {
        success: configured,
        configured,
        smtp: diagnostics,
        verification: verification
          ? {
              ok: verification.ok === true,
              reason: verification.reason || null,
              error: verification.error || null
            }
          : null,
        caller: { id: caller.id, email: caller.email, isAdmin: true }
      },
      status
    );
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status !== 401 && status !== 403) console.error('[admin/email-diagnostics]', err.message);
    return json(
      {
        success: false,
        configured: false,
        error: err instanceof HttpError ? err.message : 'Email diagnostics failed.'
      },
      status
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
