/**
 * Creates the live-production demo agent.
 *
 *   email:    vuduka.rw@gmail.com
 *   username: vuduka
 *   password: Password@123
 *   role:     agent (independent — no agency binding)
 *
 * SAFETY:
 *  - Idempotent: if the email or username already exists, it reports the
 *    existing account and does NOT overwrite it.
 *  - Verifies the production admin password as a sanity check (non-blocking).
 *
 * Run (production):
 *   NODE_ENV=production node scripts/create-demo-agent.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const EMAIL = 'vuduka.rw@gmail.com';
const USERNAME = 'vuduka';
const PASSWORD = 'Password@123';
const NAME = 'Demo Agent';
const PHONE = '+250788000003';
const ROLE = 'agent';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set. Check .env.production.');
  const dbName = uri.split('?')[0].split('/').pop();
  console.log(`Connecting to DB "${dbName}"...`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const users = mongoose.connection.collection('users');

  // ── 1. Sanity check: production admin ──
  const admin = await users.findOne({ email: 'manzialpe@gmail.com' });
  if (!admin) {
    console.log('⚠  Admin manzialpe@gmail.com not found (continuing).');
  } else {
    const pwOk = admin.password && (await bcrypt.compare('Manzi@20070', admin.password));
    console.log(`Admin check: manzialpe@gmail.com (${admin.name || '?'}) — password "${pwOk ? 'OK' : 'MISMATCH'}"`);
  }

  // ── 2. Idempotency guard ──
  const existing = await users.findOne({ $or: [{ email: EMAIL.toLowerCase() }, { username: USERNAME }] });
  if (existing) {
    console.log(`\nUser already exists — nothing changed:`);
    console.log(`  name:     ${existing.name}`);
    console.log(`  email:    ${existing.email}`);
    console.log(`  username: ${existing.username}`);
    console.log(`  role:     ${existing.role}`);
    console.log(`  roles:    ${JSON.stringify(existing.roles || [existing.role])}`);
    console.log(`  isActive: ${existing.isActive}`);
    console.log(`  agency:   ${existing.agency || '(none)'}`);
    await mongoose.disconnect();
    process.exit(0);
  }

  // ── 3. Create the agent ──
  const passwordHash = await bcrypt.hash(PASSWORD, 12);
  const now = new Date();
  const doc = {
    email: EMAIL.toLowerCase(),
    username: USERNAME,
    password: passwordHash,
    name: NAME,
    phone: PHONE,
    role: ROLE,
    roles: [ROLE],
    language: 'en',
    isActive: true,
    assignedRoutes: [],
    loyaltyPoints: 0,
    freeTickets: 0,
    bookingCount: 0,
    deviceTokens: [],
    failedLoginAttempts: 0,
    promoterStatus: 'none',
    createdAt: now,
    updatedAt: now,
  };
  const { insertedId } = await users.insertOne(doc);
  console.log(`\n✓ Demo agent created (${insertedId}):`);
  console.log(`  email:    ${doc.email}`);
  console.log(`  username: ${doc.username}`);
  console.log(`  password: ${PASSWORD}`);
  console.log(`  name:     ${doc.name}`);
  console.log(`  role:     ${doc.role}`);
  console.log(`  agency:   (none — independent)`);

  await mongoose.disconnect();
  console.log('\nDone.');
}

main().then(() => process.exit(0)).catch((e) => { console.error('ERROR:', e.message || e); process.exit(1); });
