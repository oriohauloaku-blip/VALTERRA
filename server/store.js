// SQL data access for the Valterra platform.
//
// Every function takes a `db` handle with `query(text, params)` and
// `withTransaction(fn)`. The production handle is lib/db.js; tests inject an
// in-memory fake with the same shape.

// --------------------------------------------------------------------------
// Users
// --------------------------------------------------------------------------

export async function getUserById(db, id) {
  if (!id) return null;
  const res = await db.query('select * from users where id = $1 limit 1', [id]);
  return res.rows[0] || null;
}

export async function getUserByEmail(db, email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return null;
  const res = await db.query('select * from users where lower(email) = $1 limit 1', [clean]);
  return res.rows[0] || null;
}

export async function listUsers(db) {
  const res = await db.query('select * from users order by created_at desc');
  return res.rows;
}

export async function createUser(db, fields) {
  const {
    email,
    password_hash = null,
    full_name = null,
    phone = '',
    country = 'United States',
    selected_plan = 'Standard Investor',
    tier = 'Standard Investor',
    referral_code = null,
    referred_by = null,
    is_admin = false,
    is_verified = false,
    verification_status = 'pending',
    status = 'pending'
  } = fields || {};
  const res = await db.query(
    `insert into users
       (email, password_hash, full_name, phone, country, selected_plan, tier,
        referral_code, referred_by, is_admin, is_verified, verification_status,
        status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     returning *`,
    [
      String(email).trim().toLowerCase(), password_hash, full_name, phone, country,
      selected_plan, tier, referral_code, referred_by, is_admin, is_verified,
      verification_status, status
    ]
  );
  return res.rows[0];
}

const USER_PATCH_COLUMNS = new Set([
  'email', 'password_hash', 'full_name', 'phone', 'country', 'balance', 'liquid_usd',
  'gold_balance_grams', 'profit_val', 'total_deposit', 'total_withdrawn', 'tier',
  'selected_plan', 'referral_code', 'referred_by', 'is_admin', 'is_verified',
  'verification_status', 'status'
]);

export async function updateUser(db, id, patch) {
  const keys = Object.keys(patch || {}).filter((k) => USER_PATCH_COLUMNS.has(k));
  if (!id || keys.length === 0) return getUserById(db, id);
  const sets = keys.map((k, i) => `${k} = $${i + 2}`);
  const values = keys.map((k) => patch[k]);
  const res = await db.query(
    `update users set ${sets.join(', ')}, updated_at = now() where id = $1 returning *`,
    [id, ...values]
  );
  return res.rows[0] || null;
}

export async function deleteUser(db, id) {
  if (!id) return;
  await db.query('delete from users where id = $1', [id]);
}

// --------------------------------------------------------------------------
// Platform state (single JSONB row, atomic read-modify-write)
// --------------------------------------------------------------------------

export async function readPlatformState(db) {
  const res = await db.query('select state from platform_state where id = 1');
  return (res.rows[0] && res.rows[0].state) || {};
}

export async function mutatePlatformState(db, mutator) {
  return db.withTransaction(async (client) => {
    let res = await client.query('select state from platform_state where id = 1 for update');
    if (!res.rows[0]) {
      await client.query(
        "insert into platform_state (id, state, version) values (1, '{}'::jsonb, 1) on conflict (id) do nothing"
      );
      res = await client.query('select state from platform_state where id = 1 for update');
    }
    const state = (res.rows[0] && res.rows[0].state) || {};
    const result = mutator(state);
    await client.query(
      'update platform_state set state = $1::jsonb, version = version + 1, updated_at = now() where id = 1',
      [JSON.stringify(state)]
    );
    return { state, result };
  });
}

// --------------------------------------------------------------------------
// Pending action queue
// --------------------------------------------------------------------------

const QUEUE_COLUMNS = [
  'id', 'item_type', 'user_id', 'user_name', 'user_email', 'amount', 'coin',
  'coin_amount', 'network', 'tx_hash', 'dest_address', 'plan_name', 'status',
  'notes', 'created_at', 'settled_at'
];

export async function upsertPendingQueueRows(db, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  for (const row of rows) {
    if (!row || !row.id) continue;
    const cols = QUEUE_COLUMNS.filter((c) => row[c] !== undefined);
    const placeholders = cols.map((_, i) => `$${i + 1}`);
    const updates = cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`);
    await db.query(
      `insert into pending_action_queue (${cols.join(', ')})
       values (${placeholders.join(', ')})
       on conflict (id) do update set ${updates.join(', ')}`,
      cols.map((c) => row[c])
    );
  }
}

export async function deletePendingQueueRow(db, id) {
  if (!id) return;
  await db.query('delete from pending_action_queue where id = $1', [id]);
}

export async function listPendingQueue(db) {
  const res = await db.query('select * from pending_action_queue order by created_at desc');
  return res.rows;
}

export async function deletePendingQueueByStatus(db, status) {
  await db.query('delete from pending_action_queue where status = $1', [status]);
}

export async function deletePendingQueueByUser(db, userId, email) {
  if (userId) await db.query('delete from pending_action_queue where user_id = $1', [userId]);
  if (email) await db.query('delete from pending_action_queue where lower(user_email) = $1', [String(email).toLowerCase()]);
}

// --------------------------------------------------------------------------
// Investments
// --------------------------------------------------------------------------

export async function listInvestments(db, userId = null) {
  if (userId) {
    const res = await db.query('select * from investments where user_id = $1 order by started_at desc limit 1000', [userId]);
    return res.rows;
  }
  const res = await db.query('select * from investments order by started_at desc limit 1000');
  return res.rows;
}

export async function upsertInvestment(db, row) {
  const res = await db.query(
    `insert into investments
       (user_id, contract_ref, plan_name, deposit_amount, amount, daily_profit_rate,
        daily_rate, daily_profit, status, funding_method, tx_hash, started_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     on conflict (contract_ref) do update set
       plan_name = excluded.plan_name,
       deposit_amount = excluded.deposit_amount,
       amount = excluded.amount,
       daily_profit_rate = excluded.daily_profit_rate,
       daily_rate = excluded.daily_rate,
       daily_profit = excluded.daily_profit,
       status = excluded.status,
       funding_method = excluded.funding_method,
       tx_hash = excluded.tx_hash
     returning *`,
    [
      row.user_id, row.contract_ref, row.plan_name, row.deposit_amount, row.amount,
      row.daily_profit_rate, row.daily_rate, row.daily_profit, row.status,
      row.funding_method, row.tx_hash, row.started_at || new Date().toISOString()
    ]
  );
  return res.rows[0];
}

export async function deleteInvestmentsByUser(db, userId) {
  if (userId) await db.query('delete from investments where user_id = $1', [userId]);
}

// --------------------------------------------------------------------------
// Transactions
// --------------------------------------------------------------------------

export async function insertTransaction(db, row) {
  const res = await db.query(
    `insert into transactions
       (user_id, type, category, amount, currency, status, tx_hash, wallet_address, plan_name, notes)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     returning *`,
    [
      row.user_id, row.type, row.category || 'general', row.amount,
      row.currency || 'USD', row.status || 'pending', row.tx_hash || null,
      row.wallet_address || null, row.plan_name || null, row.notes || null
    ]
  );
  return res.rows[0];
}

export async function listTransactions(db, userId) {
  const res = await db.query(
    'select * from transactions where user_id = $1 order by created_at desc limit 500',
    [userId]
  );
  return res.rows;
}

export async function deleteTransactionsByUser(db, userId) {
  if (userId) await db.query('delete from transactions where user_id = $1', [userId]);
}

// --------------------------------------------------------------------------
// Deposits & withdrawals
// --------------------------------------------------------------------------

export async function deleteDepositsByUser(db, userId) {
  if (userId) await db.query('delete from deposits where user_id = $1', [userId]);
}

export async function deleteWithdrawalsByUser(db, userId) {
  if (userId) await db.query('delete from withdrawals where user_id = $1', [userId]);
}

export async function deleteWithdrawalByRef(db, ref) {
  if (ref) await db.query('delete from withdrawals where withdrawal_ref = $1', [ref]);
}

// --------------------------------------------------------------------------
// System wallets
// --------------------------------------------------------------------------

export async function listWallets(db, { activeOnly = false } = {}) {
  const sql = activeOnly
    ? 'select * from system_wallets where is_active = true order by symbol'
    : 'select * from system_wallets order by symbol';
  const res = await db.query(sql);
  return res.rows;
}

export async function updateWallet(db, symbol, patch) {
  const allowed = ['address', 'network', 'qr_image_url', 'is_active', 'name'];
  const keys = Object.keys(patch || {}).filter((k) => allowed.includes(k));
  if (!symbol || keys.length === 0) return null;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`);
  const res = await db.query(
    `update system_wallets set ${sets.join(', ')}, updated_at = now() where symbol = $1 returning *`,
    [symbol, ...keys.map((k) => patch[k])]
  );
  return res.rows[0] || null;
}

export async function updatePendingQueueStatus(db, id, status, settledAt = null) {
  if (!id) return;
  await db.query(
    'update pending_action_queue set status = $2, settled_at = $3 where id = $1',
    [id, status, settledAt]
  );
}

/** Atomically claim a queue row for settlement: Pending -> Completed. Returns true only for the first caller. */
export async function claimPendingQueueRow(db, id, settledAt = null) {
  if (!id) return false;
  const res = await db.query(
    "update pending_action_queue set status = 'Completed', settled_at = $2 where id = $1 and status = 'Pending' returning id",
    [id, settledAt]
  );
  return Boolean(res.rows && res.rows[0]);
}

/** Release a claimed queue row back to Pending when the settle credit fails. */
export async function releasePendingQueueRow(db, id) {
  if (!id) return;
  await db.query(
    "update pending_action_queue set status = 'Pending', settled_at = null where id = $1 and status = 'Completed'",
    [id]
  );
}
