import { NextResponse } from 'next/server';
import { db } from '../../../lib/db.js';
import { getCallerFromRequest } from '../../../lib/auth.js';
import { listTransactions, insertTransaction } from '../../../server/store.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const caller = await getCallerFromRequest(request, db).catch(() => null);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  const transactions = await listTransactions(db, caller.id);
  return NextResponse.json({ success: true, transactions });
}

export async function POST(request) {
  const caller = await getCallerFromRequest(request, db).catch(() => null);
  if (!caller) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }
  let body = {};
  try { body = await request.json(); } catch (e) {}

  const type = String(body.type || '').toLowerCase();
  if (type !== 'deposit' && type !== 'withdrawal') {
    return NextResponse.json({ success: false, error: 'type must be deposit or withdrawal' }, { status: 400 });
  }
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ success: false, error: 'A positive amount is required' }, { status: 400 });
  }

  const transaction = await insertTransaction(db, {
    user_id: caller.id,
    type,
    category: type,
    amount,
    currency: body.currency || 'USD',
    status: 'pending',
    tx_hash: body.tx_hash || body.txHash || null,
    wallet_address: body.wallet_address || body.walletAddress || null,
    notes: body.notes || null
  });

  return NextResponse.json({ success: true, transaction }, { status: 201 });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
