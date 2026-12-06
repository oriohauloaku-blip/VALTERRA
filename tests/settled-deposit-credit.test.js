// Regression: a deposit the desk settled must leave the investor owning the
// contract and the principal. Approvals made before the investment write existed
// left Completed deposits with no matching contract, so the console showed $0
// under custody and the investor dashboard showed no assets.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadAdminService() {
  const adminSrc = fs.readFileSync(path.resolve('public/js/admin-service.js'), 'utf8');
  const appliedOps = [];
  const ctx = {
    window: {
      location: { origin: 'http://localhost', hostname: 'localhost', hash: '' },
      valterraPlatform: {
        apply: async (op) => {
          appliedOps.push(op);
          return { success: true };
        }
      },
      valterraApi: async () => ({ ok: true, json: async () => ({}) }),
      valterraBroadcast: () => {},
      addEventListener() {}
    },
    document: { readyState: 'loading', addEventListener() {}, getElementById: () => null },
    navigator: {},
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    atob,
    btoa,
    console
  };
  ctx.window.window = ctx.window;
  ctx.window.document = ctx.document;
  vm.createContext(ctx);
  vm.runInContext(adminSrc, ctx);
  return { admin: ctx.window.valterraAdmin, appliedOps };
}

const INVESTOR_ID = 'eeeeeeee-0000-0000-0000-000000000099';

test('a settled deposit with no contract is rebuilt into an active investment and credited', () => {
  const { admin } = loadAdminService();

  admin.registerNewUser({
    id: INVESTOR_ID,
    setActive: false,
    name: 'Ada Lovelace',
    email: 'ada@valterra.test',
    portfolioVal: 0,
    profitVal: 0,
    activeInvestments: []
  });

  admin.recordDeposit({
    id: 'DEP-PLAN-SETTLED1',
    contractId: 'INV-SETTLED1-ACT',
    planName: 'Silver Plan (15% Daily)',
    userId: INVESTOR_ID,
    userName: 'Ada Lovelace',
    userEmail: 'ada@valterra.test',
    coin: 'USDT',
    usdAmount: 3000,
    status: 'Completed'
  });

  const before = admin.getUserById(INVESTOR_ID);
  assert.equal(before.activeInvestments.length, 0, 'starts with no contract');
  assert.equal(Number(before.portfolioVal), 0, 'starts with no assets');

  admin.reconcileCompletedDeposits();

  const after = admin.getUserById(INVESTOR_ID);
  assert.equal(after.activeInvestments.length, 1, 'contract rebuilt from the settled deposit');
  assert.equal(after.activeInvestments[0].id, 'INV-SETTLED1-ACT');
  assert.equal(after.activeInvestments[0].status, 'Active');
  assert.equal(after.activeInvestments[0].dailyRate, 0.15, 'rate comes from the plan name');
  assert.ok(Number(after.portfolioVal) >= 3000, 'principal is credited to the portfolio');
});

test('the repair is idempotent: a second run adds no contract and no principal', () => {
  const { admin } = loadAdminService();

  admin.registerNewUser({
    id: INVESTOR_ID,
    setActive: false,
    name: 'Ada Lovelace',
    email: 'ada@valterra.test',
    portfolioVal: 0,
    profitVal: 0,
    activeInvestments: []
  });
  admin.recordDeposit({
    id: 'DEP-PLAN-SETTLED2',
    contractId: 'INV-SETTLED2-ACT',
    planName: 'Gold Plan (18% Daily)',
    userId: INVESTOR_ID,
    userName: 'Ada Lovelace',
    userEmail: 'ada@valterra.test',
    coin: 'BTC',
    usdAmount: 5000,
    status: 'Completed'
  });

  admin.reconcileCompletedDeposits();
  const first = admin.getUserById(INVESTOR_ID);
  const firstPortfolio = Number(first.portfolioVal);
  const firstCount = first.activeInvestments.length;

  admin.reconcileCompletedDeposits();
  const second = admin.getUserById(INVESTOR_ID);

  assert.equal(second.activeInvestments.length, firstCount, 'no duplicate contract');
  assert.equal(Number(second.portfolioVal), firstPortfolio, 'no double credit');
});

test('a pending deposit is not credited until the desk settles it', () => {
  const { admin } = loadAdminService();

  admin.registerNewUser({
    id: INVESTOR_ID,
    setActive: false,
    name: 'Ada Lovelace',
    email: 'ada@valterra.test',
    portfolioVal: 0,
    profitVal: 0,
    activeInvestments: []
  });
  admin.recordDeposit({
    id: 'DEP-PLAN-PENDING1',
    contractId: 'INV-PENDING1-ACT',
    planName: 'Bronze Plan (10% Daily)',
    userId: INVESTOR_ID,
    userName: 'Ada Lovelace',
    userEmail: 'ada@valterra.test',
    coin: 'BTC',
    usdAmount: 1000,
    status: 'Pending'
  });

  admin.reconcileCompletedDeposits();

  const user = admin.getUserById(INVESTOR_ID);
  assert.equal(user.activeInvestments.length, 0, 'pending money is not an asset yet');
  assert.equal(Number(user.portfolioVal), 0);
});
