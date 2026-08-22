import mongoose from 'mongoose';
import { env } from '../config/env';
import { Agency } from '../models';
import { Route } from '../models';
import { SystemSetting } from '../models';
import { SEED_SETTINGS, SEED_AGENCIES, SEED_ROUTES } from './seed-data';

/**
 * Production-safe seed script.
 * - Does NOT clear existing data
 * - Upserts system settings (by key)
 * - Creates agencies only if they don't exist
 * - Inserts routes only if they don't already exist (by origin + destination + agency)
 * - Safe to run multiple times (idempotent)
 */

async function seedProduction() {
  console.log('[Prod Seed] Connecting to MongoDB...');
  await mongoose.connect(env.mongodbUri);
  console.log('[Prod Seed] Connected to:', env.mongodbUri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@'));

  // ── System Settings ──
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
        console.log(`  ✓ Setting exists: ${s.key}`);
      }
    } else {
      await SystemSetting.create(s);
      console.log(`  + Created setting: ${s.key}`);
    }
  }

  // ── Agencies ──
  console.log('\n[Prod Seed] Upserting agencies...');
  const agencyMap = new Map<string, mongoose.Types.ObjectId>();

  for (const a of SEED_AGENCIES) {
    let existing = await Agency.findOne({ name: a.name });
    if (!existing) {
      existing = await Agency.create({
        ...a,
        status: 'active',
        createdBy: new mongoose.Types.ObjectId(),
      });
      console.log(`  + Created agency: ${a.name}`);
    } else {
      console.log(`  ✓ Agency exists: ${a.name} (${existing._id})`);
    }
    agencyMap.set(a.name, existing._id);
  }

  // ── Routes ──
  console.log('\n[Prod Seed] Inserting routes...');
  let created = 0;
  let skipped = 0;

  for (const r of SEED_ROUTES) {
    const agencyId = agencyMap.get(r.agencyName);
    if (!agencyId) {
      console.log(`  ✖ Skipping route ${r.origin}→${r.destination}: agency "${r.agencyName}" not found`);
      continue;
    }

    const exists = await Route.findOne({
      origin: r.origin,
      destination: r.destination,
      agency: agencyId,
    });

    if (exists) {
      const changed: string[] = [];
      if (exists.price !== r.price) {
        exists.price = r.price;
        changed.push(`price ${exists.price} → ${r.price}`);
      }
      const seedVia = r.type === 'intercity' ? '' : (r.stops[1]?.name || '');
      if ((exists.via || '') !== seedVia) {
        exists.via = seedVia || undefined;
        changed.push('via');
      }
      if (JSON.stringify(exists.departureTimes || []) !== JSON.stringify(r.departureTimes || [])) {
        exists.departureTimes = r.departureTimes || [];
        changed.push('departureTimes');
      }
      if (exists.estimatedDuration !== r.estimatedDuration) {
        exists.estimatedDuration = r.estimatedDuration;
        changed.push('estimatedDuration');
      }
      if (changed.length) {
        await exists.save();
        console.log(`  ↻ Updated route: ${r.origin} → ${r.destination} (${r.agencyName}) — ${changed.join(', ')}`);
      } else {
        console.log(`  ✓ Route exists: ${r.origin} → ${r.destination} (${r.agencyName})`);
      }
      skipped++;
      continue;
    }

    await Route.create({
      agency: agencyId,
      type: r.type,
      origin: r.origin,
      destination: r.destination,
      via: r.type === 'intercity' ? undefined : (r.stops[1]?.name || undefined),
      price: r.price,
      provinces: r.provinces,
      countries: r.countries || [],
      status: 'active',
      estimatedDuration: r.estimatedDuration,
      departureTimes: r.departureTimes || [],
    });
    console.log(`  + Created route: ${r.origin} → ${r.destination} (${r.agencyName}, ${r.price} RWF)`);
    created++;
  }

  // ── Summary ──
  const eaCount = SEED_ROUTES.filter(r => r.type === 'east_africa').length;
  const icCount = SEED_ROUTES.filter(r => r.type === 'intercity').length;
  console.log('\n═══════════════════════════════════════');
  console.log('  PRODUCTION SEED COMPLETE');
  console.log('═══════════════════════════════════════');
  console.log(`  Settings: ${SEED_SETTINGS.length} (existing + created)`);
  console.log(`  Agencies: ${SEED_AGENCIES.length} (existing + created)`);
  console.log(`  Routes:   ${created} created, ${skipped} skipped (already exist) — ${eaCount} East Africa, ${icCount} Intercity in data`);
  console.log('═══════════════════════════════════════\n');

  await mongoose.disconnect();
  process.exit(0);
}

seedProduction().catch(err => {
  console.error('[Prod Seed] Error:', err);
  process.exit(1);
});
