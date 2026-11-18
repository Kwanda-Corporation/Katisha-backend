/**
 * Clears the login lockout for a user (or all users).
 *
 * The login endpoint has two layers of protection:
 *  1. `loginLimiter` (express-rate-limit) — IP-based, in-memory, resets on
 *     server restart. This script cannot clear it; restart the server or wait.
 *  2. Account lockout — after 5 wrong passwords the account's
 *     `failedLoginAttempts`/`lockedUntil` locks it for 15 minutes. This script
 *     clears that so the account can log in again immediately.
 *
 * Usage:
 *   node scripts/reset-login-lock.js user@example.com     # one account
 *   node scripts/reset-login-lock.js --all                # every account
 *
 * Run (production):
 *   NODE_ENV=production node scripts/reset-login-lock.js vuduka.rw@gmail.com
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');

async function main() {
  const target = process.argv[2];
  if (!target) {
    console.error('Usage: node scripts/reset-login-lock.js <email|username> | --all');
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
  const users = mongoose.connection.collection('users');

  const filter = target === '--all'
    ? {}
    : { $or: [{ email: target.toLowerCase() }, { username: target.toLowerCase() }] };

  const result = await users.updateMany(
    filter,
    { $set: { failedLoginAttempts: 0 }, $unset: { lockedUntil: '' } },
  );

  console.log(`Cleared login lockout for ${result.matchedCount} user(s).`);

  const samples = await users.find(filter).limit(10).project({ name: 1, email: 1, username: 1, failedLoginAttempts: 1, lockedUntil: 1 }).toArray();
  for (const s of samples) {
    console.log(`  - ${s.name || '?'} (${s.email || s.username}) failed=${s.failedLoginAttempts} locked=${s.lockedUntil || 'none'}`);
  }

  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e.message); process.exit(1); });
