/**
 * Syncs the PRODUCTION database (katisha) with the authoritative product data
 * from "Agencies_Schedules_Combined (1).docx" — the 4 product agencies, their
 * routes, RWF fares, and departure times.
 *
 * Also promotes the system admin (manzialpe) and sets its phone/password.
 *
 * Data source: Agencies_Schedules_Combined (1).docx (root of the repo).
 *   - Jaguar Express  → Kigali–Kampala
 *   - Simba Express   → Kigali–Nairobi/Nakuru/Kisumu/Busia/Jinja/Kampala/Mbarara/Ntugamo @ 17:00
 *   - Trinity Express → Kigali–Nairobi, Kampala via Gatuna/Kagitumba, Busia, Mbarara
 *   - Taqwa Classic Coaches → Kigali–Dar es Salaam + 28 long-haul routes @ 14:30
 *
 * SAFETY: deletes all agencies NOT in the file plus their routes/schedules.
 * Intended to be run against a fresh production DB (no bookings/payments).
 *
 * Run:  NODE_ENV=production node scripts/sync-production-data.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const AGENCY_NAMES = [
  'Jaguar Express',
  'Simba Express',
  'Trinity Express',
  'Taqwa Classic Coaches',
];

// Existing agencies to rename so they match the file (name → canonical name).
const AGENCY_RENAMES = {
  'Jaguar Executive Coaches': 'Jaguar Express',
  'Simba Coach': 'Simba Express',
};

// New agency not present in the DB yet.
const NEW_AGENCY = {
  name: 'Taqwa Classic Coaches',
  email: 'info@taqwacoaches.com',
  phone: '+250788574517',
  address: 'Nyabugogo Bus Terminal, Kigali',
  provinces: ['Kigali', 'Northern', 'Eastern', 'Western', 'Southern'],
  accountNumber: '250788574517',
  accountType: 'mom',
  accountName: 'Taqwa Classic Coaches',
};

// Country per destination (used for the route.countries field).
const COUNTRY = {
  Kampala: 'Uganda', Jinja: 'Uganda', Mbarara: 'Uganda', Busia: 'Uganda', Ntugamo: 'Uganda',
  Nairobi: 'Kenya', Nakuru: 'Kenya', Kisumu: 'Kenya',
  'Dar es Salaam': 'Tanzania', Morogoro: 'Tanzania', Dodoma: 'Tanzania', Tunduma: 'Tanzania',
  Mbeya: 'Tanzania', Sumbawanga: 'Tanzania', Moshi: 'Tanzania', Arusha: 'Tanzania',
  Manyoni: 'Tanzania', Singida: 'Tanzania', Bukoba: 'Tanzania', Kigoma: 'Tanzania',
  Kabanga: 'Tanzania', Kahama: 'Tanzania', Shinyanga: 'Tanzania', Iringa: 'Tanzania',
  Mwanza: 'Tanzania', Nzega: 'Tanzania', Tabora: 'Tanzania', 'Kasumuru Boarder': 'Tanzania',
  Lusaka: 'Zambia', Lilongwe: 'Malawi', Nampula: 'Mozambique',
  Johannesburg: 'South Africa', Bulawayo: 'Zimbabwe', Mutambashwala: 'Zimbabwe', Harare: 'Zimbabwe',
  Lubumbashi: 'DR Congo', Kasumbalesa: 'DR Congo',
};

// province hint per destination (mirrors existing seed convention).
const PROVINCES_OF = (dest) => {
  const tz = ['Dar es Salaam', 'Morogoro', 'Dodoma', 'Tunduma', 'Mbeya', 'Sumbawanga', 'Moshi', 'Arusha',
    'Manyoni', 'Singida', 'Bukoba', 'Kigoma', 'Kabanga', 'Kahama', 'Shinyanga', 'Iringa', 'Mwanza',
    'Nzega', 'Tabora', 'Kasumuru Boarder', 'Lusaka', 'Lilongwe', 'Nampula', 'Johannesburg', 'Bulawayo',
    'Mutambashwala', 'Harare', 'Lubumbashi', 'Kasumbalesa'];
  return tz.includes(dest) ? ['Kigali', 'Eastern'] : ['Kigali', 'Northern'];
};

// ── Target route set: { agencyName, destination, via, price, departureTimes } ──
const JAGUAR_KAMPALA_TIMES = ['04:30', '15:00', '18:00', '20:00'];
const TRINITY_KAMPALA_TIMES = ['09:00', '19:00', '20:00', '21:00'];
const SIMBA_TIME = ['17:00'];
const TAQWA_TIME = ['14:30'];

const TARGET_ROUTES = [
  // Jaguar Express
  { agency: 'Jaguar Express', destination: 'Kampala', via: undefined, price: 35000, departureTimes: JAGUAR_KAMPALA_TIMES },

  // Simba Express
  { agency: 'Simba Express', destination: 'Nairobi', via: undefined, price: 60000, departureTimes: SIMBA_TIME },
  { agency: 'Simba Express', destination: 'Nakuru', via: undefined, price: 55000, departureTimes: SIMBA_TIME },
  { agency: 'Simba Express', destination: 'Kisumu', via: undefined, price: 50000, departureTimes: SIMBA_TIME },
  { agency: 'Simba Express', destination: 'Busia', via: undefined, price: 45000, departureTimes: SIMBA_TIME },
  { agency: 'Simba Express', destination: 'Jinja', via: undefined, price: 38000, departureTimes: SIMBA_TIME },
  { agency: 'Simba Express', destination: 'Kampala', via: undefined, price: 35000, departureTimes: SIMBA_TIME },
  { agency: 'Simba Express', destination: 'Mbarara', via: undefined, price: 25000, departureTimes: SIMBA_TIME },
  { agency: 'Simba Express', destination: 'Ntugamo', via: undefined, price: 20000, departureTimes: SIMBA_TIME },

  // Trinity Express
  { agency: 'Trinity Express', destination: 'Nairobi', via: undefined, price: 75000, departureTimes: ['14:00'] },
  { agency: 'Trinity Express', destination: 'Kampala', via: 'Gatuna', price: 38000, departureTimes: TRINITY_KAMPALA_TIMES },
  { agency: 'Trinity Express', destination: 'Kampala', via: 'Kagitumba', price: 38000, departureTimes: ['15:00'] },
  { agency: 'Trinity Express', destination: 'Busia', via: undefined, price: 55000, departureTimes: TRINITY_KAMPALA_TIMES },
  { agency: 'Trinity Express', destination: 'Mbarara', via: undefined, price: 25000, departureTimes: TRINITY_KAMPALA_TIMES },

  // Taqwa Classic Coaches (all @ 14:30)
  { agency: 'Taqwa Classic Coaches', destination: 'Dar es Salaam', via: undefined, price: 80000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Morogoro', via: undefined, price: 80000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Dodoma', via: undefined, price: 70000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Lusaka', via: undefined, price: 190000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Tunduma', via: undefined, price: 150000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Lilongwe', via: undefined, price: 190000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Kasumuru Boarder', via: undefined, price: 150000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Nampula', via: undefined, price: 300000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Johannesburg', via: undefined, price: 380000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Mbeya', via: undefined, price: 140000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Sumbawanga', via: undefined, price: 140000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Bulawayo', via: undefined, price: 260000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Mutambashwala', via: undefined, price: 185000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Lubumbashi', via: undefined, price: 240000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Harare', via: undefined, price: 240000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Moshi', via: undefined, price: 70000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Arusha', via: undefined, price: 65000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Manyoni', via: undefined, price: 55000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Singida', via: undefined, price: 55000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Bukoba', via: undefined, price: 42000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Kigoma', via: undefined, price: 50000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Kabanga', via: undefined, price: 50000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Kahama', via: undefined, price: 35000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Shinyanga', via: undefined, price: 35000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Iringa', via: undefined, price: 130000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Kasumbalesa', via: undefined, price: 230000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Mwanza', via: undefined, price: 42000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Nzega', via: undefined, price: 32000, departureTimes: TAQWA_TIME },
  { agency: 'Taqwa Classic Coaches', destination: 'Tabora', via: undefined, price: 50000, departureTimes: TAQWA_TIME },
];

const norm = (s) => (s || '').trim().toLowerCase();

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

  const bookingCount = await db.collection('bookings').countDocuments();
  if (bookingCount > 0) {
    throw new Error(`Refusing to run: ${bookingCount} bookings exist in production. This script is only safe on an empty DB.`);
  }

  // ── 1. System admin ──
  console.log('\n[1/5] System admin...');
  const admin = await db.collection('users').findOne({ $or: [{ email: 'manzialpe@gmail.com' }, { username: 'manzialpe' }] });
  if (!admin) throw new Error('manzialpe user not found in production.');
  const hashed = await bcrypt.hash('ManziAlpe@200710!', 12);
  await db.collection('users').updateOne(
    { _id: admin._id },
    { $set: { role: 'system_admin', phone: '+250793216191', password: hashed, isActive: true } }
  );
  console.log(`  ✓ system_admin set: ${admin.name} (phone +250793216191)`);

  // ── System settings defaults ──
  console.log('\n[2/5] System settings defaults...');
  const payoutDefaults = [
    { key: 'system_payout_phone', value: '+250793216191', description: 'Phone number where net ticket payouts are sent' },
  ];
  for (const s of payoutDefaults) {
    await db.collection('systemsettings').updateOne(
      { key: s.key },
      { $set: { value: s.value, description: s.description } },
      { upsert: true }
    );
    console.log(`  ✓ Setting default: ${s.key} = ${s.value}`);
  }

  // ── 2. Agencies ──
  console.log('\n[3/5] Agencies...');
  // Rename existing agencies to file names.
  for (const [oldName, newName] of Object.entries(AGENCY_RENAMES)) {
    const r = await db.collection('agencies').updateMany({ name: oldName }, { $set: { name: newName } });
    console.log(`  ↻ Renamed "${oldName}" → "${newName}" (matched ${r.matchedCount})`);
  }
  // Create missing file agencies.
  const existingAgencies = await db.collection('agencies').find({}).toArray();
  const byName = new Map(existingAgencies.map(a => [a.name, a]));
  for (const name of AGENCY_NAMES) {
    if (!byName.has(name)) {
      await db.collection('agencies').insertOne({ ...NEW_AGENCY, name, createdBy: admin._id, createdAt: new Date(), updatedAt: new Date() });
      console.log(`  + Created agency: ${name}`);
    }
  }
  const fileAgencies = await db.collection('agencies').find({ name: { $in: AGENCY_NAMES } }).toArray();
  const fileIds = new Set(fileAgencies.map(a => String(a._id)));
  console.log(`  File agencies in DB: ${fileAgencies.map(a => a.name).join(', ')}`);
  const missingFile = AGENCY_NAMES.filter(n => !fileIds.has(String(fileAgencies.find(a => a.name === n)?._id)));
  if (missingFile.length) throw new Error(`Missing file agencies after upsert: ${missingFile.join(', ')}`);

  // Delete agencies NOT in the file + their routes/schedules.
  const nonFile = existingAgencies.filter(a => !fileIds.has(String(a._id)));
  console.log(`  Deleting ${nonFile.length} non-file agencies...`);
  for (const a of nonFile) {
    const aid = a._id;
    const routeIds = await db.collection('routes').find({ agency: aid }, { projection: { _id: 1 } }).toArray();
    const ridList = routeIds.map(r => r._id);
    if (ridList.length) {
      await db.collection('routes').deleteMany({ agency: aid });
      await db.collection('routeschedules').deleteMany({ agency: aid });
      await db.collection('routeschedules').deleteMany({ route: { $in: ridList } });
      await db.collection('departureblocks').deleteMany({ $or: [{ agency: aid }, { route: { $in: ridList } }] });
    }
    await db.collection('agencies').deleteOne({ _id: aid });
  }
  console.log(`  ✓ Deleted ${nonFile.length} non-file agencies + their routes/schedules`);

  // ── 3. Routes ──
  console.log('\n[4/5] Routes...');
  const targetByAgency = new Map();
  for (const t of TARGET_ROUTES) {
    if (!targetByAgency.has(t.agency)) targetByAgency.set(t.agency, []);
    targetByAgency.get(t.agency).push(t);
  }

  let created = 0, updated = 0, deletedRoutes = 0;
  for (const agency of fileAgencies) {
    const targets = targetByAgency.get(agency.name) || [];
    const targetKeys = new Set(targets.map(t => `${norm(t.destination)}::${norm(t.via)}`));

    // Delete routes of this agency that aren't in the file.
    const existing = await db.collection('routes').find({ agency: agency._id }).toArray();
    for (const r of existing) {
      if (!targetKeys.has(`${norm(r.destination)}::${norm(r.via)}`)) {
        await db.collection('routes').deleteOne({ _id: r._id });
        await db.collection('routeschedules').deleteMany({ route: r._id });
        await db.collection('departureblocks').deleteMany({ route: r._id });
        console.log(`  ✖ Deleted route: ${r.origin} → ${r.destination}${r.via ? ' via ' + r.via : ''} (${agency.name})`);
        deletedRoutes++;
      }
    }

    // Upsert target routes.
    for (const t of targets) {
      const match = { agency: agency._id, origin: { $regex: '^kigali$', $options: 'i' }, destination: t.destination, via: t.via || null };
      const existingRoute = await db.collection('routes').findOne(match);
      const doc = {
        agency: agency._id,
        type: 'east_africa',
        origin: 'Kigali',
        destination: t.destination,
        via: t.via,
        price: t.price,
        provinces: PROVINCES_OF(t.destination),
        countries: [COUNTRY[t.destination]],
        status: 'active',
        departureTimes: t.departureTimes,
      };
      if (existingRoute) {
        const changed = [];
        if (existingRoute.price !== t.price) changed.push(`price ${existingRoute.price} → ${t.price}`);
        if (norm(existingRoute.via) !== norm(t.via)) changed.push('via');
        if (JSON.stringify(existingRoute.departureTimes || []) !== JSON.stringify(t.departureTimes)) changed.push('times');
        if (changed.length) {
          await db.collection('routes').updateOne({ _id: existingRoute._id }, { $set: doc });
          updated++;
          console.log(`  ↻ Updated: ${t.destination}${t.via ? ' via ' + t.via : ''} (${agency.name}) — ${changed.join(', ')}`);
        } else {
          console.log(`  ✓ Exists: ${t.destination}${t.via ? ' via ' + t.via : ''} (${agency.name})`);
        }
      } else {
        await db.collection('routes').insertOne({ ...doc, createdAt: new Date(), updatedAt: new Date() });
        created++;
        console.log(`  + Created: ${t.destination}${t.via ? ' via ' + t.via : ''} (${agency.name}, ${t.price} RWF)`);
      }
    }
  }

  // ── 4. Summary ──
  console.log('\n══════════════════════════════════════════');
  const finalAgencies = await db.collection('agencies').find({}).toArray();
  const finalRoutes = await db.collection('routes').find({}).toArray();
  console.log('  SYNC COMPLETE');
  console.log(`  Agencies: ${finalAgencies.length} (${finalAgencies.map(a => a.name).join(', ')})`);
  console.log(`  Routes:   ${finalRoutes.length} (created ${created}, updated ${updated}, deleted ${deletedRoutes})`);
  console.log(`  Admin:    system_admin phone +250793216191`);
  console.log('══════════════════════════════════════════');
  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
