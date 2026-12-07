// One-off repair: credit the three deposits that were marked Completed while the
// old admin settle skipped the credit. Mirrors approveDepositAction exactly.
// Usage: node scripts/repair-connel.mjs [--apply]
import { readFileSync } from 'node:fs';
import { getServerConfig, mutatePlatformState } from '../server/core.js';

const APPLY = process.argv.includes('--apply');

const env = Object.fromEntries(
  readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
    })
);

const cfg = getServerConfig(env);
const USER_ID = '6797b80d-542f-4b9e-85a1-17b1c0ce9bb3';
const USER_EMAIL = 'connelazubuike@gmail.com';

const DEPOSITS = [
  { depositId: 'DEP-PLAN-DBZMATYB3N', contractId: 'INV-3677-ACT', amount: 1999, planName: 'Bronze Plan (10% Daily)', rate: 0.10, coin: 'BTC', txHash: '0x9bbca505', date: 'Dec 6, 2026, 07:16 PM' },
  { depositId: 'DEP-PLAN-KQDY9H2JWT', contractId: 'INV-9181-ACT', amount: 3000, planName: 'Silver Plan (15% Daily)', rate: 0.15, coin: 'BTC', txHash: '0x87f9b734', date: 'Dec 7, 2026, 04:36 PM' },
  { depositId: 'DEP-PLAN-3BPDQYQJRJ', contractId: 'INV-6098-ACT', amount: 5000, planName: 'Gold Plan (18% Daily)', rate: 0.18, coin: 'BTC', txHash: '0x2d4a367d', date: 'Dec 7, 2026, 05:43 PM' }
];

const H = (extra = {}) => ({ apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}`, 'Content-Type': 'application/json', ...extra });

const pRes = await fetch(`${cfg.url}/rest/v1/profiles?id=eq.${USER_ID}&select=*`, { headers: H() });
const curr = (await pRes.json())[0];
if (!curr) throw new Error('profile not found');

let balance = Number(curr.balance) || 0;
let liquid = Number(curr.liquid_usd) || 0;
let profitVal = Number(curr.profit_val) || 0;
let totalDeposit = Number(curr.total_deposit) || 0;

const contracts = [];
const ledgers = [];
const startedAt = new Date().toISOString();

for (const d of DEPOSITS) {
  const profit = Number((d.amount * d.rate).toFixed(2));
  balance += d.amount + profit;
  liquid += profit;
  profitVal = Math.max(profitVal, profit);
  totalDeposit += d.amount;
  contracts.push({
    id: d.contractId, planName: d.planName, amount: d.amount, dailyRate: d.rate,
    dailyProfit: profit, startDate: d.date, startTimestamp: Date.now(), status: 'Active',
    accruedProfit: profit, totalEarned: profit, fundingMethod: 'crypto', coin: d.coin, txHash: d.txHash
  });
  ledgers.push({
    date: d.date, type: 'Plan Investment Approved', category: 'deposit', asset: d.coin,
    amount: `+$${d.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    txid: d.txHash, status: 'Completed'
  });
  console.log(`${d.contractId}  $${d.amount}  ${d.planName}  profit $${profit}`);
}

const patch = {
  balance, liquid_usd: liquid, profit_val: profitVal, total_deposit: totalDeposit,
  tier: DEPOSITS.at(-1).planName, selected_plan: DEPOSITS.at(-1).planName,
  updated_at: new Date().toISOString()
};

console.log('\nprofile before:', { balance: curr.balance, liquid_usd: curr.liquid_usd, profit_val: curr.profit_val, total_deposit: curr.total_deposit });
console.log('profile after :', patch);

if (!APPLY) {
  console.log('\nDRY RUN — pass --apply to write.');
  process.exit(0);
}

const ownerKeys = [USER_ID, USER_ID.toLowerCase(), USER_EMAIL];

await mutatePlatformState(cfg, (state) => {
  if (!state.userInvestments || typeof state.userInvestments !== 'object') state.userInvestments = {};
  if (!state.userTransactions || typeof state.userTransactions !== 'object') state.userTransactions = {};
  const cur = state.userInvestments[USER_ID];
  const existing = Array.isArray(cur) ? cur.slice() : [];
  for (const c of contracts) {
    const idx = existing.findIndex((i) => i && i.id === c.id);
    if (idx !== -1) existing[idx] = Object.assign({}, existing[idx], c);
    else existing.unshift(c);
  }
  ownerKeys.forEach((k) => { state.userInvestments[k] = existing; });

  const curTxs = state.userTransactions[USER_ID];
  const txs = Array.isArray(curTxs) ? curTxs : [];
  const nextTxs = ledgers.concat(txs).slice(0, 500);
  ownerKeys.forEach((k) => { state.userTransactions[k] = nextTxs; });
});
console.log('contracts written to PLATFORM_STATE');

const patchRes = await fetch(`${cfg.url}/rest/v1/profiles?id=eq.${USER_ID}`, {
  method: 'PATCH', headers: H({ Prefer: 'return=representation' }), body: JSON.stringify(patch)
});
if (!patchRes.ok) throw new Error(`profile patch failed: ${patchRes.status} ${await patchRes.text()}`);
console.log('profile credited:', (await patchRes.json())[0]);

for (const [i, d] of DEPOSITS.entries()) {
  const c = contracts[i];
  await fetch(`${cfg.url}/rest/v1/investments`, {
    method: 'POST', headers: H({ Prefer: 'resolution=merge-duplicates' }),
    body: JSON.stringify({
      user_id: USER_ID, contract_ref: c.id, plan_name: c.planName, deposit_amount: d.amount,
      amount: d.amount, daily_profit_rate: d.rate, daily_rate: d.rate, daily_profit: c.dailyProfit,
      status: 'active', funding_method: 'crypto', tx_hash: d.txHash, started_at: startedAt
    })
  }).catch((e) => console.warn('investments row:', e.message));

  await fetch(`${cfg.url}/rest/v1/transactions`, {
    method: 'POST', headers: H(),
    body: JSON.stringify({
      user_id: USER_ID, type: 'deposit', category: 'deposit', amount: d.amount,
      currency: d.coin, status: 'completed', tx_hash: d.txHash, plan_name: c.planName,
      notes: 'Repair: settled under old admin bug'
    })
  }).catch((e) => console.warn('transactions row:', e.message));
}
console.log('investments + transactions rows written');
