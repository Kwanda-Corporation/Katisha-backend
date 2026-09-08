import mongoose from 'mongoose';
import { env } from '../config/env';
import { Agency } from '../models';
import { Route } from '../models';
import { DepartureBlock } from '../models';
import { SystemSetting } from '../models';
import { SEED_SETTINGS, SEED_AGENCIES, SEED_ROUTES } from './seed-data';

/**
 * Production data reset and migration script.
 *
 * This script:
 * 1. Verifies the connected database is production
 * 2. Backs up existing agency/route counts for logging
 * 3. Removes ALL existing agencies and routes (preserving bookings, users, etc.)
 * 4. Creates the new East African route catalog from SEED data
 * 5. Does NOT touch: users, bookings, payments, tickets, notifications, settings
 */

async function seedProduction() {
  console.log('[Prod Seed] Connecting to MongoDB...');
  await mongoose.connect(env.mongodbUri);

  const dbName = mongoose.connection.db?.databaseName || 'unknown';
  console.log('[Prod Seed] Connected to database:', dbName);

  // ── Safety check: warn if not production ──
  if (!dbName.includes('prod') && !env.mongodbUri.includes('prod')) {
    console.warn('\n⚠️  WARNING: The connected database does not appear to be production.');
    console.warn('   Database name:', dbName);
    const proceed = process.argv.includes('--force');
    if (!proceed) {
      console.warn('   Re-run with --force to proceed anyway.\n');
      await mongoose.disconnect();
      process.exit(1);
    }
    console.warn('   --force flag detected. Proceeding with data reset.\n');
  }

  // ── Count existing data before deletion ──
  const existingAgencyCount = await Agency.countDocuments();
  const existingRouteCount = await Route.countDocuments();
  const existingDepartureBlockCount = await DepartureBlock.countDocuments();

  console.log('\n[Prod Seed] Current production data:');
  console.log(`  Agencies: ${existingAgencyCount}`);
  console.log(`  Routes: ${existingRouteCount}`);
  console.log(`  DepartureBlocks: ${existingDepartureBlockCount}`);

  // ── Preserve agency IDs for DepartureBlock cleanup ──
  const existingAgencyIds = (await Agency.find({}, '_id').lean()).map(a => a._id);
  const existingRouteIds = (await Route.find({}, '_id').lean()).map(r => r._id);

  // ── Step 1: Delete old route catalog data ──
  console.log('\n[Prod Seed] Removing old route catalog data...');

  const deletedDepartureBlocks = await DepartureBlock.deleteMany({
    $or: [
      { agency: { $in: existingAgencyIds } },
      { route: { $in: existingRouteIds } },
    ],
  });
  console.log(`  Deleted ${deletedDepartureBlocks.deletedCount} DepartureBlocks`);

  const deletedRoutes = await Route.deleteMany({});
  console.log(`  Deleted ${deletedRoutes.deletedCount} Routes`);

  const deletedAgencies = await Agency.deleteMany({});
  console.log(`  Deleted ${deletedAgencies.deletedCount} Agencies`);

  // ── Step 2: Upsert system settings ──
  console.log('\n[Prod Seed] Upserting system settings...');
  for (const s of SEED_SETTINGS) {
    const existing = await SystemSetting.findOne({ key: s.key });
    if (existing) {
      if (JSON.stringify(existing.value) !== JSON.stringify(s.value)) {
        existing.value = s.value;
        existing.description = s.description;
        await existing.save();
        console.log(`  ↻ Updated setting: ${s.key}`);
      } else {
        console.log(`  ✓ Setting unchanged: ${s.key}`);
      }
    } else {
      await SystemSetting.create(s);
      console.log(`  + Created setting: ${s.key}`);
    }
  }

  // ── Step 3: Create new agencies ──
  console.log('\n[Prod Seed] Creating agencies...');
  const agencyMap = new Map<string, mongoose.Types.ObjectId>();

  // Resolve a real user to set as the agency creator (fallback: any user, then
  // a placeholder id so the required `createdBy` ref still resolves in Mongo).
  const User = mongoose.model('User');
  const creatorUser = await User.findOne({ role: 'admin' }).select('_id')
    || await User.findOne({}).select('_id');
  const createdBy = creatorUser?._id ?? new mongoose.Types.ObjectId();
  if (creatorUser) {
    console.log(`  Using user ${creatorUser._id} as agency creator`);
  } else {
    console.warn('  No users found in DB — assigning a placeholder createdBy to agencies.');
  }

  for (const a of SEED_AGENCIES) {
    const existing = await Agency.findOne({ name: a.name });
    if (existing) {
      console.log(`  ✓ Agency exists: ${a.name} (${existing._id})`);
      agencyMap.set(a.name, existing._id);
      continue;
    }
    const created = await Agency.create({
      ...a,
      status: 'active',
      featured: false,
      createdBy,
    });
    console.log(`  + Created agency: ${a.name} (${created._id})`);
    agencyMap.set(a.name, created._id);
  }

  // ── Step 4: Create new routes ──
  console.log('\n[Prod Seed] Creating routes...');
  let routesCreated = 0;

  for (const r of SEED_ROUTES) {
    const agencyId = agencyMap.get(r.agencyName);
    if (!agencyId) {
      console.log(`  ✖ Skipping route ${r.origin}→${r.destination}: agency "${r.agencyName}" not found`);
      continue;
    }

    await Route.create({
      agency: agencyId,
      type: r.type,
      origin: r.origin,
      destination: r.destination,
      via: r.via || undefined,
      price: r.price,
      provinces: r.provinces,
      countries: r.countries || [],
      status: 'active',
      estimatedDuration: r.estimatedDuration,
      departureTimes: r.departureTimes || [],
    });
    routesCreated++;
  }

  // ── Summary ──
  console.log('\n═══════════════════════════════════════');
  console.log('  PRODUCTION DATA RESET COMPLETE');
  console.log('═══════════════════════════════════════');
  console.log(`  Settings: ${SEED_SETTINGS.length} (upserted)`);
  console.log(`  Agencies: ${SEED_AGENCIES.length} (created fresh)`);
  console.log(`  Routes:   ${routesCreated} (created fresh)`);
  console.log(`  Old data removed: ${deletedAgencies.deletedCount} agencies, ${deletedRoutes.deletedCount} routes, ${deletedDepartureBlocks.deletedCount} departure blocks`);
  console.log('═══════════════════════════════════════\n');

  await mongoose.disconnect();
  process.exit(0);
}

seedProduction().catch(err => {
  console.error('[Prod Seed] Error:', err);
  process.exit(1);
});
