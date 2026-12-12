import { NextResponse } from 'next/server';
import { db } from '../../../../lib/db.js';
import { getCallerFromRequest } from '../../../../lib/auth.js';
import { migrateUserPlan } from '../../../../server/plan-migration.js';
import { HttpError } from '../../../../server/core.js';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  const caller = await getCallerFromRequest(request, db).catch(() => null);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  let body = {};
  try { body = await request.json(); } catch (e) {}
  const planName = body.plan || body.planName || body.selected_plan || '';

  try {
    const result = await migrateUserPlan({ db, caller, planName });
    return NextResponse.json({
      success: true,
      changed: result.changed,
      plan: result.plan.name,
      previousPlan: result.previousPlan,
      investments: result.investments
    });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error('[plan-migrate]', err.message);
    return NextResponse.json(
      { success: false, error: err.message || 'We could not change your plan right now.' },
      { status }
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
