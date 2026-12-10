import { NextResponse } from 'next/server';
import { db } from '../../../lib/db.js';
import { getCallerFromRequest } from '../../../lib/auth.js';
import { listWallets, updateWallet } from '../../../server/store.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const caller = await getCallerFromRequest(request, db).catch(() => null);
  const wallets = await listWallets(db, { activeOnly: !(caller && caller.isAdmin) });
  return NextResponse.json({ success: true, wallets });
}

export async function PATCH(request) {
  const caller = await getCallerFromRequest(request, db).catch(() => null);
  if (!caller || !caller.isAdmin) {
    return NextResponse.json({ success: false, error: 'Administrator access required' }, { status: 403 });
  }
  let body = {};
  try { body = await request.json(); } catch (e) {}
  const symbol = String(body.symbol || '').toUpperCase();
  if (!symbol) {
    return NextResponse.json({ success: false, error: 'Missing currency symbol' }, { status: 400 });
  }
  const wallet = await updateWallet(db, symbol, {
    address: body.address,
    network: body.network,
    qr_image_url: body.qr_image_url
  });
  if (!wallet) {
    return NextResponse.json({ success: false, error: `Wallet ${symbol} not found` }, { status: 404 });
  }
  return NextResponse.json({ success: true, wallet });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PATCH, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}
