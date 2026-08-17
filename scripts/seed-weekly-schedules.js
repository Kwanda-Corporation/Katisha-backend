/**
 * Seeds the PRODUCTION database (katisha) `routeschedules` collection with a
 * weekly schedule (all 7 days) for every active route, derived from each
 * route's own `departureTimes`.
 *
 * Why: the public schedule endpoint (`GET /api/schedules/public`) returns
 * `configured:false, times:[]` until weekly (or override) schedule docs exist,
 * which made the booking site fall back to listing every half-hour slot.
 * Seeding these docs makes `computeEffectiveTimes` return the route's real
 * departure hours on any server running that logic — no redeploy required.
 *
 * Idempotent: safe to run repeatedly (upserts against the weekly unique index).
 *
 * Run:  NODE_ENV=production node scripts/seed-weekly-schedules.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri || uri.startsWith('mongodb://localhost')) {
    throw new Error('Refusing to run: MONGODB_URI is missing or looks local.');
  }
  const dbName = uri.split('?')[0].split('/').pop();
  if (dbName !== 'katisha') {
    throw new Error(`Refusing to run: DB is "${dbName}", expected "katisha".`);
  }

  console.log(`Connecting to production DB "${dbName}"...`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;

  const admin = await db.collection('users').findOne({ $or: [{ email: 'manzialpe@gmail.com' }, { username: 'manzialpe' }] });
  if (!admin) throw new Error('manzialpe user not found in production.');
  const createdBy = admin._id;

  const routes = await db.collection('routes').find({ status: 'active', departureTimes: { $exists: true, $ne: [] } }).toArray();
  console.log(`\nActive routes with departureTimes: ${routes.length}`);

  let inserted = 0, matched = 0, skipped = 0, totalDocs = 0;
  const perRoute = [];
  const col = db.collection('routeschedules');
  const now = new Date();
  let batch = [];
  const flush = async () => {
    if (!batch.length) return;
    const res = await col.bulkWrite(batch, { ordered: false });
    inserted += res.upsertedCount;
    matched += res.matchedCount;
    batch = [];
  };

  for (const r of routes) {
    const times = (r.departureTimes || []).filter(t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
    if (times.length === 0) { skipped++; continue; }
    let routeCount = 0;
    for (let day = 0; day < 7; day++) {
      for (const time of times) {
        const doc = { agency: r.agency, route: r._id, kind: 'weekly', dayOfWeek: day, travelTime: time, action: 'add', createdBy, createdAt: now, updatedAt: now };
        batch.push({
          updateOne: {
            filter: { agency: r.agency, route: r._id, kind: 'weekly', dayOfWeek: day, travelTime: time },
            update: { $setOnInsert: doc },
            upsert: true,
          },
        });
        routeCount++;
        if (batch.length >= 500) await flush();
      }
    }
    totalDocs += routeCount;
    perRoute.push({ route: `${r.origin} → ${r.destination}${r.via ? ' via ' + r.via : ''}`, count: routeCount });
  }
  await flush();

  console.log(`\nWeekly docs: ${totalDocs} (inserted ${inserted}, already present ${matched}, routes skipped ${skipped})`);
  console.log('\nPer route:');
  for (const p of perRoute) console.log(`  ${p.count.toString().padStart(3)}  ${p.route}`);

  console.log('\n══════════════════════════════════════════');
  console.log('  WEEKLY SCHEDULE SEED COMPLETE');
  console.log('══════════════════════════════════════════');
  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
