// Apply db/schema.sql to the database in DATABASE_URL.
//
//   npm run db:migrate
//
// The schema is idempotent (create table if not exists), so it is safe to run
// on every deploy.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const here = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.resolve(here, '..', 'db', 'schema.sql');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}

const sslDisabled = String(process.env.PGSSL || '').toLowerCase() === 'disable';
const pool = new Pool({
  connectionString,
  ssl: sslDisabled ? false : { rejectUnauthorized: false }
});

try {
  const sql = fs.readFileSync(schemaPath, 'utf8');
  await pool.query(sql);
  console.log('✅ Schema applied:', schemaPath);
} catch (err) {
  console.error('❌ Migration failed:', err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
