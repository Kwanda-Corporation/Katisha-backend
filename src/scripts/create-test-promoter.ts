import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { env } from '../config/env';
import User from '../models/User';
import { generateUniquePromoterCode } from '../services/CommissionService';

// Local dev/test account only. Safe to re-run: upserts by username.
const USERNAME = 'promoter';
const EMAIL = 'promoter@katisha.today';
const PASSWORD = 'Password@123';

async function main() {
  await mongoose.connect(env.mongodbUri);
  console.log(`connected: ${env.mongodbUri.replace(/\/\/[^@]*@/, '//***@')}`);

  const password = await bcrypt.hash(PASSWORD, 10);
  const existing = await User.findOne({ username: USERNAME });

  if (existing) {
    existing.password = password;
    existing.role = 'promoter';
    existing.roles = ['promoter', 'user'];
    existing.promoterStatus = 'active';
    existing.isActive = true;
    existing.promoterCode = existing.promoterCode || (await generateUniquePromoterCode());
    existing.promoterTermsAcceptedAt = existing.promoterTermsAcceptedAt || new Date();
    await existing.save();
    console.log('updated existing promoter');
  } else {
    await User.create({
      email: EMAIL,
      username: USERNAME,
      password,
      name: 'Test Promoter',
      phone: '+250788000007',
      role: 'promoter',
      roles: ['promoter', 'user'],
      promoterStatus: 'active',
      isActive: true,
      promoterCode: await generateUniquePromoterCode(),
      promoterTermsAcceptedAt: new Date(),
    });
    console.log('created new promoter');
  }

  const u = await User.findOne({ username: USERNAME }).lean();
  console.log('\n──────────── promoter test account ────────────');
  console.log(`  identifier : ${USERNAME}`);
  console.log(`  email      : ${u?.email}`);
  console.log(`  password   : ${PASSWORD}`);
  console.log(`  role       : ${u?.role}`);
  console.log(`  roles      : ${(u?.roles || []).join(', ')}`);
  console.log(`  promoterStatus : ${u?.promoterStatus}`);
  console.log(`  promoterCode   : ${u?.promoterCode}`);
  console.log('───────────────────────────────────────────────');

  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error('Fatal:', e?.message || e);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});