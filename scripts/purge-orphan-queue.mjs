// Remove pending_action_queue rows (and their PLATFORM_STATE mirrors) whose
// owner no longer exists in `users`.
//
// These orphans are leftovers from deleted test accounts: they show up as
// "Completed" deposits in the admin queue and can never be settled against a
// real account. The purge uses the same tombstone path as the admin user
// delete (server/core.js purgeUserEverywhere), so the state blob and the
// table stay in sync and the rows cannot be revived by a later sync.
//
//   node --env-file=.env scripts/purge-orphan-queue.mjs            (dry run)
//   node --env-file=.env scripts/purge-orphan-queue.mjs --apply    (delete)

import { db } from '../lib/db.js';
import { listUsers, listPendingQueue } from '../server/store.js';
import { purgeUserEverywhere } from '../server/core.js';

const apply = process.argv.includes('--apply');

const users = await listUsers(db);
const userIds = new Set(users.map((u) => String(u.id)));
const userEmails = new Set(users.map((u) => String(u.email || '').toLowerCase()));

const rows = await listPendingQueue(db);
const orphans = rows.filter((row) => {
  const uid = row.user_id ? String(row.user_id) : '';
  const email = String(row.user_email || '').toLowerCase();
  const ownedById = uid && userIds.has(uid);
  const ownedByEmail = email && userEmails.has(email);
  return !ownedById && !ownedByEmail;
});

if (orphans.length === 0) {
  console.log('No orphaned pending_action_queue rows found.');
  process.exit(0);
}

const byOwner = new Map();
for (const row of orphans) {
  const key = `${row.user_email || ''} / ${row.user_id || ''}`;
  if (!byOwner.has(key)) byOwner.set(key, { userId: row.user_id || '', email: row.user_email || '', items: [] });
  byOwner.get(key).items.push(`${row.id} (amount=${row.amount}, status=${row.status})`);
}

console.log(`Found ${orphans.length} orphaned row(s) owned by ${byOwner.size} missing user(s):`);
for (const [owner, entry] of byOwner) {
  console.log(`\n${owner}`);
  entry.items.forEach((item) => console.log(`  - ${item}`));
}

if (!apply) {
  console.log('\nDry run only. Re-run with --apply to delete these rows and their state mirrors.');
  process.exit(0);
}

const adminCaller = { id: 'admin', email: '', isAdmin: true };
for (const entry of byOwner.values()) {
  const res = await purgeUserEverywhere(db, { id: entry.userId, email: entry.email }, adminCaller);
  console.log(`Purged ${entry.email || entry.userId}: deletedId=${res.deletedId} deletedEmail=${res.deletedEmail}`);
}

const remaining = await listPendingQueue(db);
console.log(`\nDone. pending_action_queue rows remaining: ${remaining.length}`);
process.exit(0);
