import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { env } from '../config/env';
import User from '../models/User';

// Local dev/test account only. Safe to re-run: upserts by username.
const USERNAME = 'admin';
const EMAIL = 'admin@katisha.today';
const PASSWORD = process.env.TEST_ACCOUNT_PASSWORD || 'Password@123';

// Refuse to mint a privileged account anywhere but a local dev setup, and
// only when explicitly opted in via ALLOW_TEST_ACCOUNTS=true. A script like
// this sitting in the repo must never be runnable on production machinery,
// otherwise it is a backdoor admin account with a known password.
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to create test accounts while NODE_ENV=production.');
  process.exit(1);
}
if (process.env.ALLOW_TEST_ACCOUNTS !== 'true') {
  console.error('Set ALLOW_TEST_ACCOUNTS=true to create a test account (dev only).');
  process.exit(1);
}

async function main() {
  await mongoose.connect(env.mongodbUri);
  console.log(`connected: ${env.mongodbUri.replace(/\/\/[^@]*@/, '//***@')}`);

  const password = await bcrypt.hash(PASSWORD, 10);
  const existing = await User.findOne({ username: USERNAME });

  if (existing) {
    existing.password = password;
    existing.email = existing.email || EMAIL;
    existing.role = 'system_admin';
    existing.roles = ['system_admin', 'user'];
    existing.isActive = true;
    existing.failedLoginAttempts = 0;
    existing.lockedUntil = undefined;
    await existing.save();
    console.log('updated existing admin');
  } else {
    await User.create({
      email: EMAIL,
      username: USERNAME,
      password,
      name: 'System Administrator',
      phone: '250788000001',
      role: 'system_admin',
      roles: ['system_admin', 'user'],
      isActive: true,
    });
    console.log('created new admin');
  }

  const u = await User.findOne({ username: USERNAME }).lean();
  console.log('\n──────────── system admin test account ────────────');
  console.log(`  identifier : ${USERNAME}`);
  console.log(`  email      : ${u?.email}`);
  console.log(`  password   : ${PASSWORD}`);
  console.log(`  role       : ${u?.role}`);
  console.log(`  roles      : ${(u?.roles || []).join(', ')}`);
  console.log('───────────────────────────────────────────────────');

  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error('Fatal:', e?.message || e);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});