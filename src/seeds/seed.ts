import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { env } from '../config/env';
import { User } from '../models';
import { Agency } from '../models';
import { Route } from '../models';
import { SystemSetting } from '../models';
import { BusLayout } from '../models';
import { Trip } from '../models';
import { SeatAllocation } from '../models';
import { SEED_SETTINGS, SEED_AGENCIES, SEED_ROUTES } from './seed-data';
import { ensureSystemLayouts } from '../services/SeatService';
import { buildSeatLayout, seatLabelsOf } from '../utils/seatLayout';

async function seed() {
  console.log('[Seed] Connecting to MongoDB...');
  await mongoose.connect(env.mongodbUri);
  console.log('[Seed] Connected');

  // Clear existing data
  console.log('[Seed] Clearing existing data...');
  await Promise.all([
    User.deleteMany({}),
    Agency.deleteMany({}),
    Route.deleteMany({}),
    SystemSetting.deleteMany({}),
    BusLayout.deleteMany({}),
    Trip.deleteMany({}),
    SeatAllocation.deleteMany({}),
  ]);

  // ── Users ──
  console.log('[Seed] Creating users...');
  const password = await bcrypt.hash('Password@123', 10);

  const admin = await User.create({
    email: 'admin@katisha.today',
    username: 'admin',
    password,
    name: 'System Admin',
    phone: '+250788000001',
    role: 'system_admin',
    isActive: true,
  });

  const agencyAdmin = await User.create({
    email: 'agency@katisha.today',
    username: 'alice',
    password,
    name: 'Alice Mugabo',
    phone: '+250788000002',
    role: 'agency_admin',
    isActive: true,
  });

  const agent = await User.create({
    email: 'agent@katisha.today',
    username: 'bob',
    password,
    name: 'Bob Habimana',
    phone: '+250788000003',
    role: 'agent',
    isActive: true,
  });

  const pickupAgent = await User.create({
    email: 'pickup@katisha.today',
    username: 'pickup',
    password,
    name: 'Pickup Agent',
    phone: '+250788000006',
    role: 'pickup_agent',
    isActive: true,
  });

  const regularUser = await User.create({
    email: 'user@katisha.today',
    username: 'charlie',
    password,
    name: 'Charlie Niyonzima',
    phone: '+250788000004',
    role: 'user',
    isActive: true,
  });

  const agencyAdmin2 = await User.create({
    email: 'agency2@katisha.today',
    username: 'diane',
    password,
    name: 'Diane Uwimana',
    phone: '+250788000005',
    role: 'agency_admin',
    isActive: true,
  });

  console.log('[Seed] Users created:');
  console.log(`  admin@katisha.today (system_admin) / Password@123`);
  console.log(`  agency@katisha.today (agency_admin) / Password@123`);
  console.log(`  agent@katisha.today (agent) / Password@123`);
  console.log(`  user@katisha.today (user) / Password@123`);
  console.log(`  agency2@katisha.today (agency_admin) / Password@123`);
  console.log(`  pickup@katisha.today (pickup_agent) / Password@123`);

  // ── Agencies ──
  console.log('[Seed] Creating agencies...');
  const agencyMap = new Map<string, mongoose.Types.ObjectId>();

  for (const a of SEED_AGENCIES) {
    const agency = await Agency.create({
      ...a,
      status: 'active',
      createdBy: agencyAdmin._id,
    });
    agencyMap.set(a.name, agency._id);
    console.log(`  + ${a.name} (${agency._id})`);
  }

  const horizon = await Agency.findOne({ name: 'Horizon Express' });
  const stella = await Agency.findOne({ name: 'Stella Express' });

  // Link users to their agencies
  if (horizon) agencyAdmin.agency = horizon._id;
  await agencyAdmin.save();
  if (stella) agencyAdmin2.agency = stella._id;
  await agencyAdmin2.save();
  if (horizon) agent.agency = horizon._id;
  await agent.save();
  if (horizon) pickupAgent.agency = horizon._id;
  await pickupAgent.save();

  console.log('[Seed] Agencies created:', SEED_AGENCIES.map(a => a.name).join(', '));

  // ── System Settings ──
  console.log('[Seed] Creating system settings...');
  for (const s of SEED_SETTINGS) {
    await SystemSetting.create(s);
  }
  const feeSetting = SEED_SETTINGS.find(s => s.key === 'system_fee_percentage');
  console.log(`[Seed] System fee set to ${feeSetting?.value}% of ticket price (capped)`);

  // ── Routes ──
  console.log('[Seed] Creating routes...');
  const routeDocs = SEED_ROUTES.map(r => {
    const agencyId = agencyMap.get(r.agencyName);
    if (!agencyId) throw new Error(`Agency not found for route: ${r.agencyName}`);
    return {
      agency: agencyId,
      type: r.type,
      origin: r.origin,
      destination: r.destination,
      via: r.type === 'intercity' ? undefined : r.stops[1]?.name,
      price: r.price,
      provinces: r.provinces,
      countries: r.countries || [],
      status: 'active' as const,
      estimatedDuration: r.estimatedDuration,
      departureTimes: r.departureTimes || [],
    };
  });
  const routes = await Route.insertMany(routeDocs);

  console.log(`[Seed] Routes created: ${routes.length}`);

  // ── Bus layouts + seat inventory ──
  console.log('[Seed] Creating bus layouts and seat inventory...');
  await ensureSystemLayouts();

  // A Trinity Express 45-seater (2x2 + 5-seat back row), owned by the agency.
  const trinity = await Agency.findOne({ name: 'Trinity Express' });
  const trinityRoute = await Route.findOne({
    agency: trinity?._id,
    origin: 'Kigali',
    destination: 'Nairobi',
  });

  let seededTrip = null;
  if (trinity && trinityRoute) {
    const rows = buildSeatLayout({ leftSeats: 2, rightSeats: 2, rows: 10, backRow: 5 });
    const totalSeats = seatLabelsOf(rows).length;
    const layoutDoc = await BusLayout.create({
      name: 'Trinity 45-seater 2x2',
      agency: trinity._id,
      description: '45 seats: 10 rows of 2x2 plus a 5-seat back row.',
      totalSeats,
      rows: rows.rows,
      config: { leftSeats: 2, rightSeats: 2, rowCount: 10, backRow: 5, labelPrefix: '', doorAfterRow: 0 },
      isActive: true,
      isSystem: false,
      createdBy: admin._id,
    });

    // Today at 14:00, Kigali → Nairobi, Trinity Agency.
    const today = new Date();
    const travelDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    seededTrip = await Trip.create({
      agency: trinity._id,
      route: trinityRoute._id,
      travelDate,
      travelTime: '14:00',
      price: trinityRoute.price,
      busLayout: layoutDoc._id,
      totalSeats: layoutDoc.totalSeats,
      createdBy: agencyAdmin._id,
    });

    // A couple of manually taken seats (booked at the station), one blocked.
    await SeatAllocation.insertMany([
      {
        trip: seededTrip._id,
        seatNumber: '5',
        status: 'booked_manual',
        passengerName: 'Jean Paul Nkurunziza',
        passengerPhone: '+250788123001',
        paymentMethod: 'cash',
        createdBy: agencyAdmin._id,
      },
      {
        trip: seededTrip._id,
        seatNumber: '6',
        status: 'booked_manual',
        passengerName: 'Aline Uwase',
        passengerPhone: '+250788123002',
        paymentMethod: 'mom',
        note: 'Paid at Nyabugogo counter',
        createdBy: agencyAdmin._id,
      },
      {
        trip: seededTrip._id,
        seatNumber: '45',
        status: 'blocked',
        note: 'Broken seat',
        createdBy: agencyAdmin._id,
      },
    ]);
    console.log(`  + Trinity 45-seater trip ${seededTrip._id} (Kigali → Nairobi, 14:00)`);
    console.log('  + 2 manual seats taken (5, 6), 1 blocked (45)');
  } else {
    console.warn('  ! Trinity Express Kigali → Nairobi route not found — skipping trip seed');
  }

  // Summary
  const eaCount = SEED_ROUTES.filter(r => r.type === 'east_africa').length;
  const icCount = SEED_ROUTES.filter(r => r.type === 'intercity').length;
  console.log('\n═══════════════════════════════════════');
  console.log('  SEED COMPLETE');
  console.log('═══════════════════════════════════════');
  console.log(`  Users:    6`);
  console.log(`  Agencies: ${SEED_AGENCIES.length}`);
  console.log(`  Routes:   ${routes.length} (${eaCount} East Africa, ${icCount} Intercity)`);
  console.log(`  Settings: system_fee_percentage = ${feeSetting?.value}% of ticket price (capped)`);
  console.log('───────────────────────────────────────');
  console.log('  Login credentials (all):');
  console.log('  Email:    *@katisha.today');
  console.log('  Password: Password@123');
  console.log('  Agency admins linked to their agencies');
  console.log('  Agent (bob) linked to Horizon Express');
  console.log('═══════════════════════════════════════\n');

  await mongoose.disconnect();
  process.exit(0);
}

seed().catch(err => {
  console.error('[Seed] Error:', err);
  process.exit(1);
});
