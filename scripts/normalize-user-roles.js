/**
 * Normalizes legacy/unrecognized user roles to `user` (normal user).
 *
 * Legacy roles from the old system (`parent`, `driver`, `doctor`, empty,
 * unknown, etc.) are collapsed to `user`. Functional roles used elsewhere in
 * the app — `agent`, `system_admin`, `agency_admin`, `pickup_agent`,
 * `promoter` — are NEVER touched, so production keeps working.
 *
 * SAFETY:
 *  - Only ever writes the `role` field. Never deletes or changes other data.
 *  - Idempotent: safe to re-run at any time.
 *  - `DRY_RUN=1` reports what would change without writing anything.
 *
 * Run (production):
 *   NODE_ENV=production node scripts/normalize-user-roles.js
 * Dry run:
 *   NODE_ENV=production DRY_RUN=1 node scripts/normalize-user-roles.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');

/** Must stay in sync with USER_ROLES in src/models/User.ts. */
const ALLOWED_ROLES = ['user', 'agent', 'system_admin', 'agency_admin', 'pickup_agent', 'promoter'];
const DRY_RUN = process.env.DRY_RUN === '1';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set. Check .env.production.');
  if (DRY_RUN) console.log('DRY RUN — no writes will be performed.\n');

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const users = mongoose.connection.collection('users');

  console.log('Roles currently present in DB:', await users.distinct('role'));

  const filter = { role: { $nin: ALLOWED_ROLES } };
  const count = await users.countDocuments(filter);
  console.log(`Users to normalize -> "user": ${count}`);

  if (count === 0) {
    console.log('Nothing to do.');
  } else if (DRY_RUN) {
    const samples = await users.find(filter).limit(5).project({ name: 1, email: 1, role: 1 }).toArray();
    for (const s of samples) {
      console.log(`  would update: ${s.name || '?'} (${s.email || s._id}) role="${s.role}"`);
    }
  } else {
    const result = await users.updateMany(filter, { $set: { role: 'user' } });
    console.log(`Updated ${result.modifiedCount} user(s).`);
  }

  console.log('Roles after:', await users.distinct('role'));
  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
