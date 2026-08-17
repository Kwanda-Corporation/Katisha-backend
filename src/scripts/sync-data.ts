import mongoose from 'mongoose';
import { env } from '../config/env';
import { Agency } from '../models';
import { Route } from '../models';
import { SystemSetting } from '../models';
import { SEED_AGENCIES, SEED_ROUTES } from '../seeds/seed-data';

async function main() {
  await mongoose.connect(env.mongodbUri);
  console.log('Connected to:', env.mongodbUri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@'));
  const dbName = mongoose.connection.name;
  console.log('Database:', dbName);

  const seedAgencyNames = new Set(SEED_AGENCIES.map(a => a.name));

  console.log('\n── Current agencies ──');
  const agencies = await Agency.find({}).sort({ name: 1 });
  for (const a of agencies) {
    const count = await Route.countDocuments({ agency: a._id });
    console.log(`  ${a.name} (${a._id}) — ${count} routes${seedAgencyNames.has(a.name) ? '' : '  <-- NOT IN SEED'}`);
  }
  console.log(`  Total agencies: ${agencies.length}`);

  console.log('\n── Route totals ──');
  const totalRoutes = await Route.countDocuments({});
  const eaRoutes = await Route.countDocuments({ type: 'east_africa' });
  console.log(`  Total routes: ${totalRoutes} (${eaRoutes} East Africa)`);

  const settings = await SystemSetting.countDocuments({});
  console.log(`  Settings: ${settings}`);

  // ── Sync: remove legacy agencies and orphan routes to match the seed ──
  console.log('\n── Syncing to seed (removing legacy/orphan data) ──');
  let delAgencies = 0;
  for (const a of agencies) {
    if (!seedAgencyNames.has(a.name)) {
      const before = await Route.countDocuments({ agency: a._id });
      await Route.deleteMany({ agency: a._id });
      await Agency.deleteOne({ _id: a._id });
      console.log(`  Removed legacy agency "${a.name}" + ${before} routes`);
      delAgencies++;
    }
  }

  const seedRouteKeys = new Set(SEED_ROUTES.map(r => `${r.origin}|${r.destination}|${r.agencyName}`));
  const remaining = await Route.find({});
  let delRoutes = 0;
  for (const r of remaining) {
    const agency = await Agency.findById(r.agency);
    const key = `${r.origin}|${r.destination}|${agency?.name || ''}`;
    if (seedRouteKeys.has(key)) continue;
    await Route.deleteOne({ _id: r._id });
    console.log(`  Removed orphan route: ${r.origin} → ${r.destination} (${agency?.name || 'deleted agency'})`);
    delRoutes++;
  }

  console.log(`\n  Removed: ${delAgencies} legacy agencies, ${delRoutes} orphan routes`);

  // ── Final state ──
  console.log('\n── Final state ──');
  const finalAgencies = await Agency.find({}).sort({ name: 1 });
  const finalRoutes = await Route.countDocuments({});
  const finalEA = await Route.countDocuments({ type: 'east_africa' });
  console.log(`  Agencies: ${finalAgencies.length} → ${finalAgencies.map(a => a.name).join(', ')}`);
  console.log(`  Routes: ${finalRoutes} (${finalEA} East Africa)`);

  await mongoose.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error('Error:', err);
  process.exit(1);
});
