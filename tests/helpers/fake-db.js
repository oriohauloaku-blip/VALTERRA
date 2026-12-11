// In-memory stand-in for lib/db.js used by the server tests.
//
// It implements the same `query(text, params)` / `withTransaction(fn)` shape
// that server/store.js and lib/auth.js expect, matching on the SQL text the
// store actually issues. It is deliberately small: only the statements the
// platform runs are supported, and anything else throws so a new query cannot
// silently pass tests without a fake.

import crypto from 'node:crypto';

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function createFakeDb(seed = {}) {
  const tables = {
    users: (seed.users || []).map((u) => ({ ...u })),
    sessions: (seed.sessions || []).map((s) => ({ ...s })),
    email_verifications: (seed.email_verifications || []).map((r) => ({ ...r })),
    password_resets: (seed.password_resets || []).map((r) => ({ ...r })),
    pending_action_queue: (seed.pending_action_queue || []).map((r) => ({ ...r })),
    investments: (seed.investments || []).map((r) => ({ ...r })),
    deposits: (seed.deposits || []).map((r) => ({ ...r })),
    withdrawals: (seed.withdrawals || []).map((r) => ({ ...r })),
    transactions: (seed.transactions || []).map((r) => ({ ...r })),
    system_wallets: (seed.system_wallets || []).map((r) => ({ ...r }))
  };

  let platformState = seed.platform_state ? clone(seed.platform_state) : null;
  let platformVersion = seed.platform_version || 1;

  const calls = [];

  const norm = (sql) => String(sql).replace(/\s+/g, ' ').trim().toLowerCase();

  function query(text, params = []) {
    const sql = norm(text);
    calls.push({ sql, params });

    // ---------------------------------------------------------------- users
    if (sql.startsWith('select * from users where id = $1')) {
      return { rows: tables.users.filter((u) => u.id === params[0]).map(clone) };
    }
    if (sql.startsWith('select * from users where lower(email) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      return { rows: tables.users.filter((u) => String(u.email || '').toLowerCase() === email).map(clone) };
    }
    if (sql.startsWith('select * from users order by created_at desc')) {
      return { rows: tables.users.slice().map(clone) };
    }
    if (sql.startsWith('insert into users')) {
      const cols = [
        'email', 'password_hash', 'full_name', 'phone', 'country', 'selected_plan', 'tier',
        'referral_code', 'referred_by', 'is_admin', 'is_verified', 'verification_status',
        'status', 'status'
      ];
      const row = { id: crypto.randomUUID(), created_at: new Date().toISOString() };
      cols.forEach((c, i) => { row[c] = params[i] === undefined ? null : params[i]; });
      tables.users.push(row);
      return { rows: [clone(row)] };
    }
    if (sql.startsWith('update users set')) {
      const setPart = sql.slice('update users set '.length, sql.indexOf(' where id = $1'));
      const cols = setPart.split(',').map((s) => s.trim().split(' = ')[0]);
      const target = tables.users.find((u) => u.id === params[0]);
      if (!target) return { rows: [] };
      cols.forEach((c, i) => { target[c] = params[i + 1]; });
      target.updated_at = new Date().toISOString();
      return { rows: [clone(target)] };
    }
    if (sql.startsWith('delete from users where id = $1')) {
      tables.users = tables.users.filter((u) => u.id !== params[0]);
      return { rows: [] };
    }

    // ------------------------------------------------------------- sessions
    if (sql.startsWith('insert into sessions')) {
      const row = {
        user_id: params[0],
        token_hash: params[1],
        expires_at: params[2],
        user_agent: params[3],
        ip: params[4]
      };
      tables.sessions.push(row);
      return { rows: [clone(row)] };
    }
    if (sql.includes('from sessions s') && sql.includes('join users u')) {
      const session = tables.sessions.find((s) => s.token_hash === params[0]);
      if (!session) return { rows: [] };
      if (new Date(session.expires_at).getTime() <= Date.now()) return { rows: [] };
      const user = tables.users.find((u) => u.id === session.user_id);
      if (!user) return { rows: [] };
      return {
        rows: [{
          id: user.id,
          email: user.email,
          full_name: user.full_name,
          is_admin: user.is_admin,
          is_verified: user.is_verified,
          verification_status: user.verification_status,
          status: user.status,
          expires_at: session.expires_at
        }]
      };
    }
    if (sql.startsWith('delete from sessions where token_hash = $1')) {
      tables.sessions = tables.sessions.filter((s) => s.token_hash !== params[0]);
      return { rows: [] };
    }
    if (sql.startsWith('delete from sessions where user_id = $1')) {
      tables.sessions = tables.sessions.filter((s) => s.user_id !== params[0]);
      return { rows: [] };
    }

    // -------------------------------------------------- verification tokens
    if (sql.startsWith('insert into email_verifications') || sql.startsWith('insert into password_resets')) {
      const table = sql.includes('email_verifications') ? 'email_verifications' : 'password_resets';
      const row = { id: crypto.randomUUID(), user_id: params[0], token_hash: params[1], expires_at: params[2], used_at: null };
      tables[table].push(row);
      return { rows: [clone(row)] };
    }
    if (sql.startsWith('select * from email_verifications') || sql.startsWith('select * from password_resets')) {
      const table = sql.includes('email_verifications') ? 'email_verifications' : 'password_resets';
      const row = tables[table].find((r) => r.token_hash === params[0] && !r.used_at);
      if (!row) return { rows: [] };
      if (new Date(row.expires_at).getTime() <= Date.now()) return { rows: [] };
      return { rows: [clone(row)] };
    }
    if (sql.startsWith('update email_verifications set used_at') || sql.startsWith('update password_resets set used_at')) {
      const table = sql.includes('email_verifications') ? 'email_verifications' : 'password_resets';
      const row = tables[table].find((r) => r.token_hash === params[0]);
      if (row) row.used_at = new Date().toISOString();
      return { rows: [] };
    }

    // ------------------------------------------------------- platform state
    if (sql.startsWith('select state from platform_state where id = 1')) {
      return { rows: platformState ? [{ state: clone(platformState) }] : [] };
    }
    if (sql.startsWith('insert into platform_state')) {
      if (!platformState) platformState = {};
      return { rows: [] };
    }
    if (sql.startsWith('update platform_state set state')) {
      platformState = JSON.parse(params[0]);
      platformVersion += 1;
      return { rows: [] };
    }

    // --------------------------------------------------- pending queue rows
    if (sql.startsWith('insert into pending_action_queue')) {
      const cols = sql.slice(sql.indexOf('(') + 1, sql.indexOf(')')).split(',').map((s) => s.trim());
      const row = {};
      cols.forEach((c, i) => { row[c] = params[i]; });
      const idx = tables.pending_action_queue.findIndex((r) => r.id === row.id);
      if (idx === -1) tables.pending_action_queue.push(row);
      else tables.pending_action_queue[idx] = Object.assign({}, tables.pending_action_queue[idx], row);
      return { rows: [clone(row)] };
    }
    if (sql.startsWith('select * from pending_action_queue order by created_at desc')) {
      return { rows: tables.pending_action_queue.slice().map(clone) };
    }
    if (sql.startsWith('delete from pending_action_queue where id = $1')) {
      tables.pending_action_queue = tables.pending_action_queue.filter((r) => r.id !== params[0]);
      return { rows: [] };
    }
    if (sql.startsWith('delete from pending_action_queue where status = $1')) {
      tables.pending_action_queue = tables.pending_action_queue.filter((r) => r.status !== params[0]);
      return { rows: [] };
    }
    if (sql.startsWith('delete from pending_action_queue where user_id = $1')) {
      tables.pending_action_queue = tables.pending_action_queue.filter((r) => r.user_id !== params[0]);
      return { rows: [] };
    }
    if (sql.startsWith('delete from pending_action_queue where lower(user_email) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      tables.pending_action_queue = tables.pending_action_queue.filter(
        (r) => String(r.user_email || '').toLowerCase() !== email
      );
      return { rows: [] };
    }
    if (sql.startsWith('select id, status from pending_action_queue where id = $1')) {
const row = tables.pending_action_queue.find((r) => r.id === params[0]);
return { rows: row ? [{ id: row.id, status: row.status }] : [] };
}
if (sql.startsWith("update pending_action_queue set status = 'completed'")) {
const row = tables.pending_action_queue.find((r) => r.id === params[0]);
if (row && row.status === 'Pending') {
row.status = 'Completed';
row.settled_at = params[1];
return { rows: [{ id: row.id }] };
}
return { rows: [] };
}
if (sql.startsWith("update pending_action_queue set status = 'pending'")) {
const row = tables.pending_action_queue.find((r) => r.id === params[0]);
if (row && row.status === 'Completed') {
row.status = 'Pending';
row.settled_at = null;
}
return { rows: [] };
}
if (sql.startsWith('update pending_action_queue set status')) {
      const row = tables.pending_action_queue.find((r) => r.id === params[0]);
      if (row) { row.status = params[1]; row.settled_at = params[2]; }
      return { rows: [] };
    }

    // ---------------------------------------------------------- investments
    if (sql.startsWith('insert into investments')) {
      const row = {
        user_id: params[0], contract_ref: params[1], plan_name: params[2],
        deposit_amount: params[3], amount: params[4], daily_profit_rate: params[5],
        daily_rate: params[6], daily_profit: params[7], status: params[8],
        funding_method: params[9], tx_hash: params[10], started_at: params[11]
      };
      const idx = tables.investments.findIndex((r) => r.contract_ref === row.contract_ref);
      if (idx === -1) tables.investments.push(row);
      else tables.investments[idx] = Object.assign({}, tables.investments[idx], row);
      return { rows: [clone(row)] };
    }
    if (sql.startsWith('select * from investments where user_id = $1')) {
      return { rows: tables.investments.filter((r) => r.user_id === params[0]).map(clone) };
    }
    if (sql.startsWith('select * from investments order by')) {
      return { rows: tables.investments.slice().map(clone) };
    }
    if (sql.startsWith('delete from investments where user_id = $1')) {
      tables.investments = tables.investments.filter((r) => r.user_id !== params[0]);
      return { rows: [] };
    }

    // --------------------------------------------------------- transactions
    if (sql.startsWith('insert into transactions')) {
      const row = {
        id: crypto.randomUUID(),
        user_id: params[0], type: params[1], category: params[2], amount: params[3],
        currency: params[4], status: params[5], tx_hash: params[6],
        wallet_address: params[7], plan_name: params[8], notes: params[9],
        created_at: new Date().toISOString()
      };
      tables.transactions.push(row);
      return { rows: [clone(row)] };
    }
    if (sql.startsWith('select * from transactions where user_id = $1')) {
      return { rows: tables.transactions.filter((r) => r.user_id === params[0]).map(clone) };
    }
    if (sql.startsWith('delete from transactions where user_id = $1')) {
      tables.transactions = tables.transactions.filter((r) => r.user_id !== params[0]);
      return { rows: [] };
    }

    // ------------------------------------------------ deposits / withdrawals
    if (sql.startsWith('delete from deposits where user_id = $1')) {
      tables.deposits = tables.deposits.filter((r) => r.user_id !== params[0]);
      return { rows: [] };
    }
    if (sql.startsWith('delete from withdrawals where user_id = $1')) {
      tables.withdrawals = tables.withdrawals.filter((r) => r.user_id !== params[0]);
      return { rows: [] };
    }
    if (sql.startsWith('delete from withdrawals where withdrawal_ref = $1')) {
      tables.withdrawals = tables.withdrawals.filter((r) => r.withdrawal_ref !== params[0]);
      return { rows: [] };
    }

    // ------------------------------------------------------- system wallets
    if (sql.startsWith('select * from system_wallets')) {
      const rows = sql.includes('is_active = true')
        ? tables.system_wallets.filter((w) => w.is_active === true)
        : tables.system_wallets;
      return { rows: rows.slice().map(clone) };
    }
    if (sql.startsWith('update system_wallets set')) {
      const setPart = sql.slice('update system_wallets set '.length, sql.indexOf(' where symbol = $1'));
      const cols = setPart.split(',').map((s) => s.trim().split(' = ')[0]);
      const target = tables.system_wallets.find((w) => w.symbol === params[0]);
      if (!target) return { rows: [] };
      cols.forEach((c, i) => { target[c] = params[i + 1]; });
      target.updated_at = new Date().toISOString();
      return { rows: [clone(target)] };
    }

    throw new Error(`fake-db: unsupported query: ${sql.slice(0, 120)}`);
  }

  // The transaction client routes through `db.query` so instrumentation (and
  // the unsupported-statement guard) applies inside transactions too.
  const client = { query: (text, params) => db.query(text, params) };

  const db = {
    query,
    async withTransaction(fn) {
      // Snapshot so a thrown mutator leaves the store untouched, like a rollback.
      const snapshot = clone(tables);
      const stateSnapshot = clone(platformState);
      const versionSnapshot = platformVersion;
      try {
        return await fn(client);
      } catch (err) {
        Object.keys(tables).forEach((k) => { tables[k] = snapshot[k]; });
        platformState = stateSnapshot;
        platformVersion = versionSnapshot;
        throw err;
      }
    }
  };

  const handle = {
    db,
    tables,
    calls,
    get platformState() { return platformState; },
    get platformVersion() { return platformVersion; },
    setPlatformState(next) { platformState = clone(next); },
    /** Seed a live session for a user and return the raw token. */
    seedSession(userId, { expiresAt = new Date(Date.now() + 3600_000) } = {}) {
      const token = crypto.randomBytes(16).toString('hex');
      tables.sessions.push({
        user_id: userId,
        token_hash: sha256(token),
        expires_at: expiresAt,
        user_agent: 'test',
        ip: '127.0.0.1'
      });
      return token;
    }
  };

  return handle;
}

export { sha256 };
