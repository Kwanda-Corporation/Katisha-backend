/**
 * Seeds the LOCAL development API with a demo passenger, approved drivers,
 * approved cars and published trips (live cars on the road + scheduled trips)
 * so the new taxi flow can be tried on a phone against `npm run dev`.
 *
 * Usage (from the `server/` folder, with the API running on :5001):
 *   node scripts/seed-taxi-demo.js
 *
 * Safe to re-run: demo users and their driver profiles / cars / trips are
 * removed first. Never run this against production.
 */
const path = require('path');
const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const API = process.env.TAXI_DEMO_API || 'http://127.0.0.1:5001/api';
const MONGO_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/vuduka';
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-do-not-use-in-production';

if (/mongodb\+srv|mongodb\.net/i.test(MONGO_URI)) {
  console.error('Refusing to seed: MONGODB_URI points at a remote cluster. Use the local database.');
  process.exit(1);
}

const DEMO_PASSWORD = 'Demo1234!';
const DOC = 'https://example.com/katisha-demo/document.jpg';

// Real geocoded points: "Nyabugogo, Muhima sector, Kigali" (where intercity
// trips leave from) and Huye town. Passengers can pick any place within the
// 2 km detour of the route between them.
const KIGALI = { lng: 30.0533, lat: -1.9379 };
const KIGALI_NAME = 'Nyabugogo, Kigali';
const HUYE = { lng: 29.7394, lat: -2.5967 };

const DEMO_PASSENGER = {
  username: 'demo',
  name: 'Demo Passenger',
  phone: '+250788000123',
};

const DEMO_DRIVERS = [
  {
    username: 'demo_driver1',
    name: 'Eric Nkurunziza',
    phone: '+250788000124',
    vehicle: { make: 'Toyota', modelName: 'RAV4', year: 2021, color: 'Silver', plateNumber: 'RAD 501 A', seats: 4, carType: 'comfort' },
  },
  {
    username: 'demo_driver2',
    name: 'Jean Bosco',
    phone: '+250788000125',
    vehicle: { make: 'Hyundai', modelName: 'Tucson', year: 2022, color: 'White', plateNumber: 'RAD 502 B', seats: 4, carType: 'comfort' },
  },
  {
    username: 'demo_driver3',
    name: 'Alice Uwase',
    phone: '+250788000126',
    vehicle: { make: 'Toyota', modelName: 'Hiace', year: 2020, color: 'White', plateNumber: 'RAD 503 C', seats: 6, carType: 'van' },
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, endpoint, token, body) {
  let lastMessage = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${API}${endpoint}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = {};
    try {
      json = await res.json();
    } catch (_) {}
    if (res.ok) return json.data;
    lastMessage = `${method} ${endpoint} → ${res.status} ${json.message || JSON.stringify(json)}`;
    // The API rate-limits requests per minute; seeding publishes many trips
    // quickly, so wait for the window to roll over and retry.
    if (res.status === 429) {
      await sleep(15000);
      continue;
    }
    break;
  }
  throw new Error(lastMessage);
}

function sign(user) {
  return jwt.sign({ userId: String(user._id), role: user.role || 'user' }, JWT_SECRET, { expiresIn: '2h' });
}

function kigaliTomorrowAt(hour) {
  const nowShifted = new Date(Date.now() + 2 * 3600 * 1000); // Rwanda is UTC+2
  const startUtc = Date.UTC(nowShifted.getUTCFullYear(), nowShifted.getUTCMonth(), nowShifted.getUTCDate() + 1) - 2 * 3600 * 1000;
  return new Date(startUtc + hour * 3600 * 1000);
}

function straightRoad(origin, dest) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(dest.lat - origin.lat);
  const dLng = toRad(dest.lng - origin.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(origin.lat)) * Math.cos(toRad(dest.lat)) * Math.sin(dLng / 2) ** 2;
  const distance = 2 * R * Math.asin(Math.sqrt(a));
  return {
    geometry: {
      type: 'LineString',
      coordinates: [
        [origin.lng, origin.lat],
        [(origin.lng + dest.lng) / 2, (origin.lat + dest.lat) / 2],
        [dest.lng, dest.lat],
      ],
    },
    distanceMeters: Math.round(distance),
    durationSeconds: Math.round(distance / 12),
  };
}

/**
 * Publishes a trip through the API (real Mapbox road route). If the routing
 * provider is unavailable (network/Mapbox outage), falls back to inserting the
 * trip directly with a straight-line route so the demo stays usable.
 */
async function createTrip(db, driver, origin, destination, departureAt, spec) {
  try {
    const trip = (await api('POST', '/taxi/driver/trips', driver.token, {
      vehicleId: driver.vehicleId,
      tripType: spec.tripType,
      originName: origin.name,
      destinationName: 'Huye',
      origin: { lng: origin.lng, lat: origin.lat },
      destination,
      departureAt,
      seatsTotal: spec.seatsTotal,
      pricePerSeat: spec.pricePerSeat,
      ...(spec.privatePrice ? { privatePrice: spec.privatePrice } : {}),
    })).trip;
    return { _id: String(trip._id), departureAt: trip.departureAt };
  } catch (err) {
    if (!/503|Routing service/i.test(err.message)) throw err;
    const road = straightRoad(origin, destination);
    const now = new Date();
    const driverId = new mongoose.Types.ObjectId(String(driver.user._id));
    const doc = {
      driver: driverId,
      vehicle: new mongoose.Types.ObjectId(driver.vehicleId),
      ownerType: 'driver',
      owner: driverId,
      route: {
        originName: origin.name,
        destinationName: 'Huye',
        origin: { type: 'Point', coordinates: [origin.lng, origin.lat] },
        destination: { type: 'Point', coordinates: [destination.lng, destination.lat] },
        stops: [],
        geometry: road.geometry,
        distanceMeters: road.distanceMeters,
        durationSeconds: road.durationSeconds,
      },
      departureAt: new Date(departureAt),
      tripType: spec.tripType,
      seatsTotal: spec.seatsTotal,
      seatsAvailable: spec.seatsTotal,
      pricePerSeat: spec.pricePerSeat,
      ...(spec.privatePrice ? { privatePrice: spec.privatePrice } : {}),
      currency: 'RWF',
      status: 'scheduled',
      acceptingRequests: true,
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
    const res = await db.collection('taxitrips').insertOne(doc);
    console.log(`  [fallback] trip inserted directly (routing unavailable): ${origin.name} -> Huye`);
    return { _id: String(res.insertedId), departureAt: doc.departureAt.toISOString() };
  }
}

async function upsertUser(db, { username, name, phone, role = 'user', roles = ['user'] }) {
  const password = await bcrypt.hash(DEMO_PASSWORD, 10);
  const now = new Date();
  const existing = await db.collection('users').findOne({ username });
  const base = {
    username,
    password,
    name,
    phone,
    role,
    roles,
    language: 'en',
    isActive: true,
    loyaltyPoints: 0,
    freeTickets: 0,
    bookingCount: 0,
    failedLoginAttempts: 0,
    promoterStatus: 'none',
    deviceTokens: [],
    updatedAt: now,
  };
  if (existing) {
    await db.collection('users').updateOne({ _id: existing._id }, { $set: base });
    return { ...existing, ...base };
  }
  const result = await db.collection('users').insertOne({ ...base, createdAt: now, __v: 0 });
  return { _id: result.insertedId, ...base };
}

async function main() {
  console.log(`API: ${API}`);
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  const db = mongoose.connection.db;
  console.log(`Database: ${mongoose.connection.name}`);

  // ---- cleanup previous demo data -------------------------------------------------
  const demoUsernames = [DEMO_PASSENGER.username, ...DEMO_DRIVERS.map((d) => d.username)];
  const oldUsers = await db.collection('users').find({ username: { $in: demoUsernames } }).toArray();
  const oldIds = oldUsers.map((u) => u._id);
  if (oldIds.length) {
    const oldTrips = await db.collection('taxitrips').find({ driver: { $in: oldIds } }).project({ _id: 1 }).toArray();
    const tripIds = oldTrips.map((t) => t._id);
    if (tripIds.length) {
      await db.collection('taxibookings').deleteMany({ trip: { $in: tripIds } });
    }
    await db.collection('taxitrips').deleteMany({ driver: { $in: oldIds } });
    await db.collection('vehicles').deleteMany({ owner: { $in: oldIds } });
    await db.collection('driverprofiles').deleteMany({ user: { $in: oldIds } });
    await db.collection('notifications').deleteMany({ user: { $in: oldIds } });
  }

  const health = await fetch(`${API.replace(/\/api$/, '')}/health`).catch(() => null);
  if (!health || !health.ok) {
    throw new Error(`API not reachable at ${API}. Start it first: npm run dev (in server/).`);
  }

  // ---- admin (reviewer) ------------------------------------------------------------
  let admin = await db.collection('users').findOne({ role: 'system_admin' });
  if (!admin) {
    admin = await upsertUser(db, { username: 'demo_admin', name: 'Demo Admin', phone: '+250788000120', role: 'system_admin', roles: ['system_admin'] });
  }
  const adminToken = sign(admin);

  // ---- demo passenger ----------------------------------------------------------------
  const passenger = await upsertUser(db, DEMO_PASSENGER);

  // ---- drivers + cars + approval ----------------------------------------------------
  const drivers = [];
  for (const d of DEMO_DRIVERS) {
    const user = await upsertUser(db, { username: d.username, name: d.name, phone: d.phone });
    const token = sign(user);
    await api('POST', '/taxi/driver/apply', token, {
      licenseNumber: `DL-DEMO-${d.username.slice(-1)}`,
      nationalIdNumber: `119908001234560${d.username.slice(-1)}`,
      licenseDoc: DOC,
      nationalIdDoc: DOC,
      payoutPhone: d.phone,
    });
    const vehicle = (await api('POST', '/taxi/driver/vehicles', token, {
      ...d.vehicle,
      photo: DOC,
      documents: { registration: DOC, insurance: DOC, inspection: DOC },
    })).vehicle;

    const profile = await db.collection('driverprofiles').findOne({ user: user._id });
    await api('PATCH', `/taxi/admin/drivers/${profile._id}/review`, adminToken, { action: 'approve' });
    await api('PATCH', `/taxi/admin/vehicles/${vehicle._id}/review`, adminToken, { action: 'approve' });
    // Demo drivers start Online (saved server-side) with a seeded rating so the
    // driver home and profile header can be tried immediately after seeding.
    await db.collection('driverprofiles').updateOne(
      { _id: profile._id },
      {
        $set: {
          isOnline: true,
          onlineSince: new Date(),
          lastOnlineAt: new Date(),
          ratingAvg: 4.8,
          ratingCount: 12,
        },
      },
    );

    drivers.push({ user, token, vehicleId: String(vehicle._id), plateNumber: d.vehicle.plateNumber, carType: d.vehicle.carType, seats: d.vehicle.seats });
  }

  // ---- trips --------------------------------------------------------------------------
  // The passenger's pickup point is their location district, so demo trips are
  // published from every Kigali district (plus Nyabugogo) to Huye. That way the
  // new trip planner finds taxis whichever Kigali district the phone resolves to.
  const ORIGINS = [
    { name: KIGALI_NAME, ...KIGALI },
    { name: 'Nyarugenge District', lng: 30.048, lat: -1.958 },
    { name: 'Gasabo District', lng: 30.12, lat: -1.925 },
    { name: 'Kicukiro District', lng: 30.105, lat: -1.985 },
    // Popular pickup neighbourhoods used by the pickup autocomplete modal.
    { name: 'Remera', lng: 30.111074, lat: -1.95827 },
    { name: 'Kimironko', lng: 30.137636, lat: -1.942748 },
  ];
  const inTenMinutes = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const liveSpecs = [
    { driver: drivers[0], tripType: 'shared', seatsTotal: 4, pricePerSeat: 5000 },
    { driver: drivers[1], tripType: 'private', seatsTotal: 4, pricePerSeat: 5000, privatePrice: 20000 },
    { driver: drivers[2], tripType: 'shared', seatsTotal: 6, pricePerSeat: 3500 },
  ];
  const published = [];
  for (const origin of ORIGINS) {
    for (const spec of liveSpecs) {
      const trip = await createTrip(db, spec.driver, origin, HUYE, inTenMinutes, spec);
      await api('POST', `/taxi/driver/trips/${trip._id}/start`, spec.driver.token);
      await api('POST', `/taxi/driver/trips/${trip._id}/location`, spec.driver.token, {
        lng: origin.lng, lat: origin.lat, heading: 180, speedKmh: 35,
      });
      published.push({ type: `${spec.driver.carType} ${spec.tripType}`, status: 'live', plate: spec.driver.plateNumber, origin: origin.name });
    }
  }

  // Scheduled trips for tomorrow morning (shared + private) from every origin.
  for (const origin of ORIGINS) {
    const scheduled = await createTrip(db, drivers[0], origin, HUYE, kigaliTomorrowAt(9).toISOString(), {
      tripType: 'shared', seatsTotal: 4, pricePerSeat: 5000,
    });
    published.push({ type: 'comfort shared (tomorrow 09:00)', status: 'scheduled', plate: drivers[0].plateNumber, departureAt: scheduled.departureAt, origin: origin.name });

    const scheduledPrivate = await createTrip(db, drivers[1], origin, HUYE, kigaliTomorrowAt(9).toISOString(), {
      tripType: 'private', seatsTotal: 4, pricePerSeat: 5000, privatePrice: 20000,
    });
    published.push({ type: 'comfort private (tomorrow 09:00)', status: 'scheduled', plate: drivers[1].plateNumber, departureAt: scheduledPrivate.departureAt, origin: origin.name });
  }

  // ---- sanity check: the passenger search finds the live cars -------------------------
  const passengerToken = sign(passenger);
  const search = await api('POST', '/taxi/search', passengerToken, {
    pickup: { name: 'Nyabugogo', ...KIGALI },
    destination: { name: 'Huye District', ...HUYE },
    passengers: 1,
  });

  console.log('\nDemo taxi data ready.');
  console.log(`  Passenger login: username "${DEMO_PASSENGER.username}" / phone "${DEMO_PASSENGER.phone}" / password "${DEMO_PASSWORD}"`);
  console.log(`  Live Kigali → Huye options available right now: ${search.taxis.length}`);
  for (const option of search.taxis) {
    console.log(`   - ${option.tripType} ${option.vehicle.carType} · ${option.vehicle.plateNumber} · ${option.driver.name} · RWF ${option.totalPrice}`);
  }
  console.log(`  Scheduled trips published: ${published.filter((p) => p.status === 'scheduled').length} (tomorrow 09:00 from every Kigali district origin)`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('Seed failed:', err.message);
  try {
    await mongoose.disconnect();
  } catch (_) {}
  process.exit(1);
});
