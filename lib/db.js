// PostgreSQL access for the Valterra platform.
//
// One pooled connection per server process, configured from DATABASE_URL.
// Neon (and most managed Postgres) require TLS; set PGSSL=disable for a local
// server without SSL. Handlers accept an injected `db` object so tests can run
// against an in-memory fake without a live database.

import pg from 'pg';

const { Pool } = pg;

let pool = null;

export function getPool() {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Add your PostgreSQL connection string to the environment.');
  }
  const sslDisabled = String(process.env.PGSSL || '').toLowerCase() === 'disable';
  pool = new Pool({
    connectionString,
    ssl: sslDisabled ? false : { rejectUnauthorized: false },
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000
  });
  pool.on('error', (err) => {
    console.error('[db] idle client error:', err.message);
  });
  return pool;
}

export async function query(text, params = []) {
  return getPool().query(text, params);
}

export async function withTransaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_e) {}
    throw err;
  } finally {
    client.release();
  }
}

/** The default database handle passed to server handlers. */
export const db = { query, withTransaction };
