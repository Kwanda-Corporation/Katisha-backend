process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.GOOGLE_CLIENT_ID = '';
process.env.NODE_ENV = 'test';
process.env.PAYMENT_ENV = 'sandbox';
process.env.PAWAPAY_DEPOSIT_FEE_RATE = '0.018791';

import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import routes from '../routes';
import User from '../models/User';
import Agency from '../models/Agency';
import Route from '../models/Route';
import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import TaxiTrip from '../models/TaxiTrip';
import TaxiBooking from '../models/TaxiBooking';
import Payment from '../models/Payment';
import Refund from '../models/Refund';
import Notification from '../models/Notification';
import SystemSetting from '../models/SystemSetting';
import { generateAccessToken } from '../utils/jwt';
import { paymentService } from '../services/PaymentService';
import { setRoutingProvider, RoutingUnavailableError } from '../services/RoutingService';
import { applyCallbackStatus } from '../services/DepositVerifyService';
import { expireDueTaxiBookings } from '../services/TaxiSweeperService';
import { rwandaDayRange } from '../services/TaxiEligibilityService';
import { snapPointToPolyline } from '../utils/taxiGeoMath';

const MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/katisha_taxi_flow_test';

/* -------------------------------------------------------------------------- */
/*                        Deterministic road network mock                     */
/* -------------------------------------------------------------------------- */

type P = [number, number];
const KIGALI: P = [30.0619, -1.9441];
const HUYE: P = [29.7394, -2.5967];
// Kamonyi sits halfway along the Kigali -> Huye corridor for this test network.
const KAMONYI: P = [(KIGALI[0] + HUYE[0]) / 2, (KIGALI[1] + HUYE[1]) / 2];
const NAIROBI: P = [36.8219, -1.2921];
const ROAD: P[] = [KIGALI, KAMONYI, HUYE];

/** A point on the Kigali -> Huye road at fraction `f` (0 = Kigali, 1 = Huye). */
const alongRoute = (f: number): P => [
  KIGALI[0] + (HUYE[0] - KIGALI[0]) * f,
  KIGALI[1] + (HUYE[1] - KIGALI[1]) * f,
];

/**
 * Routing mock that behaves like a real road network: every waypoint snaps to
 * the Kigali-Kamonyi-Huye road; travelling between two points costs the road
 * distance between their snap points plus the spur from/to the road. This
 * makes an on-route pickup cost 0 detour and an off-route pickup cost twice
 * its distance from the road — exactly the geometry the engine must handle.
 * Driving speed is a constant 12 m/s (43 km/h).
 */
function buildMockRoute(waypoints: P[]) {
  const coords: P[] = [waypoints[0]];
  let distance = 0;
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1];
    const b = waypoints[i];
    const sa = snapPointToPolyline(a, ROAD)!;
    const sb = snapPointToPolyline(b, ROAD)!;
    distance += sa.offsetMeters + Math.abs(sa.alongMeters - sb.alongMeters) + sb.offsetMeters;
    coords.push(sa.point, sb.point, b);
  }
  const deduped = coords.filter(
    (c, i) => i === 0 || c[0] !== coords[i - 1][0] || c[1] !== coords[i - 1][1],
  );
  return {
    geometry: { type: 'LineString' as const, coordinates: deduped },
    distanceMeters: Math.round(distance),
    durationSeconds: Math.round(distance / 12),
  };
}

function installRoutingMock() {
  setRoutingProvider({
    directions: async (waypoints) => {
      if (!Array.isArray(waypoints) || waypoints.length < 2) {
        throw new RoutingUnavailableError('At least two waypoints are required');
      }
      return buildMockRoute(waypoints as P[]);
    },
  });
}

/* -------------------------------------------------------------------------- */
/*                                  Fixtures                                  */
/* -------------------------------------------------------------------------- */

let app: express.Express;
let seq = 0;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function registerUser(name = 'Passenger') {
  seq += 1;
  const username = `taxi_flow_${seq}`;
  const phone = `+25078${String(30000000 + seq)}`;
  const res = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'Pass123!', name, phone });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, id: res.body.data.user.id as string, phone, name };
}

async function makeAdmin(): Promise<string> {
  seq += 1;
  const admin = await User.create({
    username: `taxi_flow_admin_${seq}`,
    password: 'x',
    name: 'Flow Admin',
    phone: `+25079${String(30000000 + seq)}`,
    role: 'system_admin',
    roles: ['system_admin'],
  });
  return generateAccessToken({ userId: String(admin._id), role: 'system_admin' });
}

/** Registers a passenger, applies as driver, adds a car, and has an admin approve both. */
async function makeApprovedDriver(adminToken: string, opts: { name?: string; seats?: number } = {}) {
  seq += 1;
  const user = await registerUser(opts.name || `Driver ${seq}`);
  const doc = 'https://uploads.katisha.test/driver-docs/doc.jpg';
  const applied = await request(app)
    .post('/api/taxi/driver/apply')
    .set(auth(user.token))
    .send({
      licenseNumber: `DL-${seq}`,
      nationalIdNumber: `1199${seq}0000000000`,
      licenseDoc: doc,
      nationalIdDoc: doc,
      payoutPhone: user.phone,
    });
  if (applied.status !== 201) throw new Error(`apply failed: ${applied.status}`);

  const vehicle = await request(app)
    .post('/api/taxi/driver/vehicles')
    .set(auth(user.token))
    .send({
      make: 'Toyota',
      modelName: 'RAV4',
      color: 'Silver',
      plateNumber: `RAD ${String(100 + seq)} F`,
      seats: opts.seats ?? 4,
      carType: 'comfort',
      photo: doc,
      documents: { registration: doc, insurance: doc, inspection: doc },
    });
  if (vehicle.status !== 201) throw new Error(`vehicle failed: ${vehicle.status}`);

  const profile = await DriverProfile.findOne({ user: user.id });
  await request(app)
    .patch(`/api/taxi/admin/drivers/${profile!._id}/review`)
    .set(auth(adminToken))
    .send({ action: 'approve' })
    .expect(200);
  await request(app)
    .patch(`/api/taxi/admin/vehicles/${vehicle.body.data.vehicle._id}/review`)
    .set(auth(adminToken))
    .send({ action: 'approve' })
    .expect(200);

  return {
    token: user.token,
    id: user.id,
    phone: user.phone,
    name: user.name,
    vehicleId: vehicle.body.data.vehicle._id as string,
    plateNumber: `RAD ${String(100 + seq)} F`,
  };
}

let tripSeq = 0;

async function publishTrip(
  driverToken: string,
  vehicleId: string,
  overrides: Record<string, any> = {},
) {
  tripSeq += 1;
  const res = await request(app)
    .post('/api/taxi/driver/trips')
    .set(auth(driverToken))
    .send({
      vehicleId,
      tripType: 'shared',
      originName: 'Kigali',
      destinationName: 'Huye',
      origin: { lng: KIGALI[0], lat: KIGALI[1] },
      destination: { lng: HUYE[0], lat: HUYE[1] },
      departureAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      seatsTotal: 4,
      pricePerSeat: 5000,
      ...overrides,
    });
  if (res.status !== 201) {
    throw new Error(`publish failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data.trip;
}

async function goLive(driverToken: string, tripId: string, at: P = KIGALI) {
  const started = await request(app)
    .post(`/api/taxi/driver/trips/${tripId}/start`)
    .set(auth(driverToken));
  if (started.status !== 200) throw new Error(`start failed: ${started.status} ${JSON.stringify(started.body)}`);
  await moveCar(driverToken, tripId, at);
  return started.body.data.trip;
}

async function moveCar(driverToken: string, tripId: string, at: P, extra: Record<string, any> = {}) {
  const res = await request(app)
    .post(`/api/taxi/driver/trips/${tripId}/location`)
    .set(auth(driverToken))
    .send({ lng: at[0], lat: at[1], heading: 180, speedKmh: 45, ...extra });
  if (res.status !== 200) throw new Error(`location failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

interface BookingPayloadOverrides {
  pickup?: P;
  destination?: P;
  pickupName?: string;
  destinationName?: string;
  passengers?: number;
  phone?: string;
  method?: string;
}

function bookingBody(tripId: string, overrides: BookingPayloadOverrides = {}) {
  const pickup = overrides.pickup ?? KAMONYI;
  const destination = overrides.destination ?? HUYE;
  return {
    tripId,
    pickup: { name: overrides.pickupName ?? 'Kamonyi', lng: pickup[0], lat: pickup[1] },
    destination: { name: overrides.destinationName ?? 'Huye', lng: destination[0], lat: destination[1] },
    passengers: overrides.passengers ?? 1,
    phone: overrides.phone ?? '+250788123456',
    method: overrides.method ?? 'mom',
  };
}

async function requestBooking(passengerToken: string, tripId: string, overrides: BookingPayloadOverrides = {}) {
  return request(app)
    .post('/api/taxi/bookings')
    .set(auth(passengerToken))
    .send(bookingBody(tripId, overrides));
}

async function markBookingPaid(bookingId: string, depositId: string) {
  await applyCallbackStatus(depositId, 'COMPLETED');
  return Payment.findOne({ depositId });
}

let depositSeq = 0;
const depositIds = new Map<string, string>(); // paymentId → depositId

function installPaymentMocks() {
  jest
    .spyOn(paymentService, 'initiateCollection')
    .mockImplementation(async (params: any) => {
      depositSeq += 1;
      const depositId = `test-deposit-${depositSeq}`;
      if (!params.taxiBookingId) throw new Error('expected taxiBookingId in this test');
      const payment = await Payment.create({
        taxiBooking: params.taxiBookingId,
        purpose: 'taxi',
        kind: 'collection',
        amount: params.amount,
        currency: params.currency,
        method: params.method,
        phone: params.phoneNumber,
        status: 'processing',
        provider: params.provider || 'MTN_MOMO_RWA',
        depositId,
      });
      depositIds.set(String(payment._id), depositId);
      return { payment, depositId };
    });

  let refundSeq = 0;
  jest
    .spyOn(paymentService, 'initiateRefundPayout')
    .mockImplementation(async () => {
      refundSeq += 1;
      return { payoutId: `test-refund-payout-${refundSeq}`, completed: true };
    });
}

async function search(token: string, body: Record<string, any>) {
  return request(app)
    .post('/api/taxi/search')
    .set(auth(token))
    .send(body);
}

function tomorrowKigaliAt(hour: number): Date {
  const { start } = rwandaDayRange(new Date(Date.now() + 24 * 3600 * 1000));
  return new Date(start.getTime() + hour * 3600 * 1000);
}

/* -------------------------------------------------------------------------- */
/*                                 Lifecycle                                  */
/* -------------------------------------------------------------------------- */

beforeAll(async () => {
  await mongoose.connect(MONGO_URI);
  app = express();
  app.use(express.json());
  app.use('/api', routes);
}, 30000);

afterAll(async () => {
  setRoutingProvider();
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

beforeEach(async () => {
  installRoutingMock();
  installPaymentMocks();
  depositIds.clear();
  await Promise.all([
    User.deleteMany({}),
    Agency.deleteMany({}),
    Route.deleteMany({}),
    DriverProfile.deleteMany({}),
    Vehicle.deleteMany({}),
    TaxiTrip.deleteMany({}),
    TaxiBooking.deleteMany({}),
    Payment.deleteMany({}),
    Refund.deleteMany({}),
    Notification.deleteMany({}),
    SystemSetting.deleteMany({}),
  ]);
  await Agency.create({
    name: 'Test Bus Co',
    email: 'bus@test.rw',
    phone: '+250788000001',
    accountNumber: '123456',
    accountType: 'mom',
    accountName: 'Test Bus Co',
    createdBy: new mongoose.Types.ObjectId(),
    status: 'active',
  });
  const agency = await Agency.findOne();
  await Route.create([
    {
      agency: agency!._id,
      type: 'intercity',
      origin: 'Kigali',
      destination: 'Huye',
      price: 5000,
    },
    {
      agency: agency!._id,
      type: 'east_africa',
      origin: 'Kigali',
      destination: 'Nairobi',
      price: 35000,
    },
  ]);
});

afterEach(() => {
  jest.restoreAllMocks();
});

/* ========================================================================== */
/*                        Journey rules: Rwanda vs regional                    */
/* ========================================================================== */

describe('Journey rules: domestic taxis + buses, regional buses only', () => {
  it('shows taxis with existing bus options alongside for a journey inside Rwanda', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser('Rwanda traveller');

    const res = await search(passenger.token, {
      pickup: { name: 'Kigali', lng: KIGALI[0], lat: KIGALI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
      scheduledPickupAt: trip.departureAt,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.region).toBe('rwanda');
    expect(res.body.data.region).toBe('rwanda');
    expect(res.body.data.mode).toBe('scheduled');
    // The taxi published for that day is offered...
    expect(res.body.data.taxis).toHaveLength(1);
    expect(res.body.data.taxis[0].tripId).toBe(trip._id);
    // ...with the existing intercity bus option alongside (not the regional one).
    expect(res.body.data.buses).toHaveLength(1);
    expect(res.body.data.buses[0].destination).toBe('Huye');
    expect(res.body.data.buses[0].effectivePrice).toBe(5000);
    expect(res.body.data.buses[0].agency.name).toBe('Test Bus Co');
  });

  it('shows buses only for a cross-border (regional East African) journey', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser('Regional traveller');

    const res = await search(passenger.token, {
      pickup: { name: 'Kigali', lng: KIGALI[0], lat: KIGALI[1] },
      destination: { name: 'Nairobi', lng: NAIROBI[0], lat: NAIROBI[1] },
      passengers: 1,
    });

    expect(res.status).toBe(200);
    expect(res.body.data.region).toBe('regional');
    expect(res.body.data.taxis).toEqual([]);
    expect(res.body.data.taxiBookingAllowed).toBe(false);
    expect(res.body.data.buses).toHaveLength(1);
    expect(res.body.data.buses[0].destination).toBe('Nairobi');
    expect(res.body.data.buses[0].type).toBe('east_africa');
  });

  it('refuses to create a taxi booking that leaves Rwanda', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser();

    const res = await requestBooking(passenger.token, trip._id, {
      pickup: KIGALI,
      destination: NAIROBI,
      // Even if the trip itself is domestic, the passenger's journey is not.
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/within Rwanda/i);
  });
});

/* ========================================================================== */
/*                Done means #1: book a taxi for tomorrow, driver accepts     */
/* ========================================================================== */

describe('Scheduled booking for tomorrow', () => {
  it('lets a passenger book tomorrow and the driver accept, complete, and get rated', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Eric Driver' });
    const departureAt = tomorrowKigaliAt(10); // 10:00 Kigali time tomorrow
    const trip = await publishTrip(driver.token, driver.vehicleId, {
      departureAt: departureAt.toISOString(),
    });
    const passenger = await registerUser('Aline Passenger');

    // --- search for tomorrow (scheduled mode) ---
    const found = await search(passenger.token, {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
      scheduledPickupAt: tomorrowKigaliAt(12).toISOString(),
    });
    expect(found.status).toBe(200);
    expect(found.body.data.mode).toBe('scheduled');
    expect(found.body.data.taxis).toHaveLength(1);
    const option = found.body.data.taxis[0];
    expect(option).toMatchObject({
      tripId: trip._id,
      tripType: 'shared',
      pricePerSeat: 5000,
      totalPrice: 5000,
      seatsAvailable: 4,
      driver: { name: 'Eric Driver' },
      vehicle: { plateNumber: driver.plateNumber },
    });
    // The hour matters: a slot far from when this trip reaches Kamonyi is empty.
    const tooLate = await search(passenger.token, {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
      scheduledPickupAt: tomorrowKigaliAt(18).toISOString(),
    });
    expect(tooLate.status).toBe(200);
    expect(tooLate.body.data.taxis).toHaveLength(0);

    expect(new Date(option.pickupAt).getTime()).toBeGreaterThan(departureAt.getTime());
    expect(new Date(option.arrivalAt).getTime()).toBeGreaterThan(new Date(option.pickupAt).getTime());
    expect(option.tripMinutes).toBeGreaterThan(0);

    // --- request the booking ---
    const created = await requestBooking(passenger.token, trip._id, {
      pickup: KAMONYI,
      pickupName: 'Kamonyi',
      destination: HUYE,
      destinationName: 'Huye',
    });
    expect(created.status).toBe(201);
    const booking = created.body.data.booking;
    expect(booking.status).toBe('pending');
    expect(booking.paymentStatus).toBe('processing');
    expect(booking.fare).toMatchObject({
      total: 5000,
      commission: 500,
      driverNet: 4500,
      commissionRatePct: 10,
      currency: 'RWF',
    });
    expect(booking.scheduledPickupAt).toBeTruthy();
    // Scheduled requests give the driver 10 minutes to answer.
    const windowMs = new Date(booking.respondBy).getTime() - new Date(booking.requestedAt).getTime();
    expect(windowMs).toBe(600 * 1000);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(3);

    // The Mobile Money collection is confirmed asynchronously by the provider
    // webhook (simulated here) before the driver answers.
    expect(await applyCallbackStatus(created.body.data.payment.depositId, 'COMPLETED')).toBe('paid');

    // Driver is notified of the new request with what they need to decide.
    const driverNotice = await Notification.findOne({ user: driver.id, type: 'taxi_request' });
    expect(driverNotice).toBeTruthy();

    // --- privacy before confirmation: no phone numbers ---
    const asPassengerBefore = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(passenger.token));
    expect(asPassengerBefore.status).toBe(200);
    expect(asPassengerBefore.body.data.booking.driver.phone).toBeUndefined();

    // Drivers only receive requests while their online switch is on.
    await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: true })
      .expect(200);

    const driverInbox = await request(app)
      .get('/api/taxi/driver/requests')
      .set(auth(driver.token));
    expect(driverInbox.status).toBe(200);
    const requestView = driverInbox.body.data.requests.find((r: any) => r.id === booking.id);
    expect(requestView).toBeTruthy();
    expect(requestView.pickup.name).toBe('Kamonyi');
    expect(requestView.passengers).toBe(1);
    expect(requestView.fare.driverNet).toBe(4500);
    expect(requestView.detour.extraSeconds).toBeGreaterThanOrEqual(0);
    expect(requestView.passenger.phone).toBeUndefined(); // no phone before confirmation

    // Only the assigned driver sees the request; a passenger can't read the inbox.
    const passengerInbox = await request(app)
      .get('/api/taxi/driver/requests')
      .set(auth(passenger.token));
    expect(passengerInbox.status).toBe(403);

    // --- driver accepts ---
    const accepted = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/accept`)
      .set(auth(driver.token));
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.booking.status).toBe('confirmed');
    expect(accepted.body.data.booking.timeline.acceptedAt).toBeTruthy();
    expect(accepted.body.data.booking.driverActions).toEqual(
      expect.arrayContaining(['driver_arrived', 'cancelled', 'no_show']),
    );
    expect(
      await Notification.countDocuments({ user: passenger.id, type: 'taxi_request_accepted' }),
    ).toBe(1);

    // Accepting twice is refused.
    const twice = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/accept`)
      .set(auth(driver.token));
    expect(twice.status).toBe(409);

    // --- after confirmation the passenger sees the driver phone ---
    const asPassengerAfter = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(passenger.token));
    expect(asPassengerAfter.body.data.booking.driver.phone).toBe(driver.phone);
    expect(asPassengerAfter.body.data.booking.canCancel).toBe(true);
    // Driver sees the passenger phone too now.
    const driverActive = await request(app)
      .get('/api/taxi/driver/bookings?scope=active')
      .set(auth(driver.token));
    expect(driverActive.body.data.bookings[0].passenger.phone).toBe(passenger.phone);

    // --- trip steps ---
    for (const [action, expected] of [
      ['arrived', 'driver_arrived'],
      ['onboard', 'passenger_onboard'],
      ['start', 'in_progress'],
      ['complete', 'completed'],
    ] as const) {
      const step = await request(app)
        .post(`/api/taxi/driver/bookings/${booking.id}/${action}`)
        .set(auth(driver.token));
      expect(step.status).toBe(200);
      expect(step.body.data.booking.status).toBe(expected);
    }

    const done = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(passenger.token));
    const finalBooking = done.body.data.booking;
    expect(finalBooking.status).toBe('completed');
    expect(finalBooking.canRate).toBe(true);
    // Live/contact sharing stops when the trip ends.
    expect(finalBooking.driver.phone).toBeUndefined();
    expect(finalBooking.timeline.completedAt).toBeTruthy();
    expect(finalBooking.statusHistory.map((h: any) => h.status)).toEqual([
      'pending',
      'confirmed',
      'driver_arrived',
      'passenger_onboard',
      'in_progress',
      'completed',
    ]);
    expect(finalBooking.paymentHistory.map((h: any) => h.status)).toEqual([
      'pending',
      'processing',
      'paid',
    ]);

    // --- rating ---
    const rated = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/rate`)
      .set(auth(passenger.token))
      .send({ stars: 5, comment: 'Smooth trip' });
    expect(rated.status).toBe(200);
    expect(rated.body.data.booking.rating.stars).toBe(5);
    const profile = await DriverProfile.findOne({ user: driver.id });
    expect(profile!.ratingAvg).toBe(5);
    expect(profile!.ratingCount).toBe(1);
    expect(profile!.tripsCompleted).toBe(1);

    const secondRating = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/rate`)
      .set(auth(passenger.token))
      .send({ stars: 1 });
    expect(secondRating.status).toBe(409);

    // --- earnings after commission ---
    const earnings = await request(app)
      .get('/api/taxi/driver/earnings')
      .set(auth(driver.token));
    expect(earnings.status).toBe(200);
    expect(earnings.body.data.totals).toEqual({ trips: 1, gross: 5000, commission: 500, net: 4500 });
    expect(earnings.body.data.recent[0].referenceCode).toBe(booking.referenceCode);
  });

  it('gives a private booking the whole vehicle at the private price', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId, {
      tripType: 'private',
      privatePrice: 20000,
      departureAt: tomorrowKigaliAt(9).toISOString(),
    });
    const passenger = await registerUser();

    const created = await requestBooking(passenger.token, trip._id, {
      pickup: KIGALI,
      destination: HUYE,
      passengers: 3,
    });
    expect(created.status).toBe(201);
    expect(created.body.data.booking.tripType).toBe('private');
    expect(created.body.data.booking.fare.total).toBe(20000);
    expect(created.body.data.booking.fare.commission).toBe(2000);
    expect(created.body.data.booking.fare.driverNet).toBe(18000);
    // The whole car is taken: no seats left for anyone else.
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);
  });
});

/* ========================================================================== */
/*     Done means #2: a passenger in Kamonyi books the last seat on the road  */
/* ========================================================================== */

describe('Booking a car already on the road (live shared trip)', () => {
  it('lets a passenger in Kamonyi book the last seat on an approaching Kigali -> Huye trip', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Jean Driver' });
    const trip = await publishTrip(driver.token, driver.vehicleId, {
      departureAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      seatsTotal: 4,
    });

    // A first group of 3 takes three seats from Kigali to Huye.
    const group = await registerUser('Group of three');
    const groupBooking = await requestBooking(group.token, trip._id, {
      pickup: KIGALI,
      pickupName: 'Kigali',
      destination: HUYE,
      passengers: 3,
    });
    expect(groupBooking.status).toBe(201);
    await request(app)
      .post(`/api/taxi/driver/bookings/${groupBooking.body.data.booking.id}/accept`)
      .set(auth(driver.token))
      .expect(200);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);

    // The driver goes online and shares location at the start of the road.
    await goLive(driver.token, trip._id, KIGALI);

    const kamonyiPassenger = await registerUser('Kamonyi passenger');

    // --- the passenger in Kamonyi searches for a ride now ---
    const live = await search(kamonyiPassenger.token, {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
    });
    expect(live.status).toBe(200);
    expect(live.body.data.mode).toBe('live');
    expect(live.body.data.taxis).toHaveLength(1);
    const option = live.body.data.taxis[0];
    expect(option.tripId).toBe(trip._id);
    expect(option.seatsAvailable).toBe(1);
    expect(option.totalPrice).toBe(5000);
    // The car is before the pickup and the ETA is road-routing based.
    expect(option.pickupMinutes).toBe(Math.ceil(buildMockRoute([KIGALI, KAMONYI]).distanceMeters / 12 / 60));
    expect(option.detour.extraMeters).toBe(0);
    expect(new Date(option.arrivalAt).getTime()).toBeGreaterThan(new Date(option.pickupAt).getTime());
    // Only an approximate car position is exposed before confirmation.
    expect(option.carLocation).toEqual({
      lng: Math.round(KIGALI[0] * 100) / 100,
      lat: Math.round(KIGALI[1] * 100) / 100,
    });
    expect(JSON.stringify(option)).not.toContain(driver.phone);

    // Not enough seats for two passengers: the car is full for them.
    const twoSeats = await search(kamonyiPassenger.token, {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 2,
    });
    expect(twoSeats.body.data.taxis).toHaveLength(0);

    // --- book the last seat ---
    const booked = await requestBooking(kamonyiPassenger.token, trip._id, {
      pickup: KAMONYI,
      pickupName: 'Kamonyi',
      destination: HUYE,
      destinationName: 'Huye',
    });
    expect(booked.status).toBe(201);
    const booking = booked.body.data.booking;
    expect(booking.status).toBe('pending');
    expect(booking.trip.liveLocation).toBeNull(); // exact car position not shared yet
    expect(booking.driver.phone).toBeUndefined();
    expect(booking.scheduledPickupAt).toBeNull(); // live booking, not scheduled
    // Live requests must be answered within 10 minutes.
    expect(
      new Date(booking.respondBy).getTime() - new Date(booking.requestedAt).getTime(),
    ).toBe(600 * 1000);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(0);

    // --- driver sees the request details (pin, pax, destination, earnings, detour) ---
    await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: true })
      .expect(200);
    const inbox = await request(app).get('/api/taxi/driver/requests').set(auth(driver.token));
    const reqView = inbox.body.data.requests.find((r: any) => r.id === booking.id);
    expect(reqView).toBeTruthy();
    expect(reqView.pickup.name).toBe('Kamonyi');
    expect(reqView.passengers).toBe(1);
    expect(reqView.destination.name).toBe('Huye');
    expect(reqView.fare.driverNet).toBe(4500);
    expect(reqView.detour.extraSeconds).toBe(0);
    expect(reqView.eta.pickupMinutes).toBe(option.pickupMinutes);
    // The previously confirmed group is NOT in the pending inbox.
    expect(inbox.body.data.requests.some((r: any) => r.id === groupBooking.body.data.booking.id)).toBe(false);

    // Another driver cannot accept someone else's request.
    const otherDriver = await makeApprovedDriver(admin);
    const foreign = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/accept`)
      .set(auth(otherDriver.token));
    expect(foreign.status).toBe(404);

    // --- driver accepts; the car has not passed Kamonyi so it succeeds ---
    const accepted = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/accept`)
      .set(auth(driver.token));
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.booking.status).toBe('confirmed');

    // --- exact live position is now shared with the confirmed passenger ---
    const mid = alongRoute(0.2); // still before Kamonyi
    await moveCar(driver.token, trip._id, mid);
    const confirmedView = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(kamonyiPassenger.token));
    expect(confirmedView.body.data.booking.trip.liveLocation).toMatchObject({
      lng: mid[0],
      lat: mid[1],
    });
    expect(confirmedView.body.data.booking.driver.phone).toBe(driver.phone);

    // The driver can finish the passenger's leg.
    for (const action of ['arrived', 'onboard', 'start', 'complete']) {
      const step = await request(app)
        .post(`/api/taxi/driver/bookings/${booking.id}/${action}`)
        .set(auth(driver.token));
      expect(step.status).toBe(200);
    }
    const finished = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(kamonyiPassenger.token));
    expect(finished.body.data.booking.status).toBe('completed');
    expect(finished.body.data.booking.driver.phone).toBeUndefined();
    expect(finished.body.data.booking.trip.liveLocation).toBeNull();
  });

  it('books an on-route pickup with a small road detour but rejects one beyond the detour limit', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser();

    // ~780 m off the road => ~1.56 km added detour: inside the 2 km limit.
    const nearPickup: P = [KAMONYI[0] + 0.007, KAMONYI[1]];
    const near = await search(passenger.token, {
      pickup: { name: 'Near Kamonyi', lng: nearPickup[0], lat: nearPickup[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
    });
    expect(near.body.data.taxis).toHaveLength(1);
    const extra = near.body.data.taxis[0].detour.extraMeters;
    expect(extra).toBeGreaterThan(1200);
    expect(extra).toBeLessThanOrEqual(2000);

    // ~2.2 km off the road => ~4.4 km added detour: beyond the 2 km limit.
    const farPickup: P = [KAMONYI[0] + 0.02, KAMONYI[1]];
    const far = await search(passenger.token, {
      pickup: { name: 'Far from Kamonyi', lng: farPickup[0], lat: farPickup[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
    });
    expect(far.body.data.taxis).toHaveLength(0);

    const directBooking = await requestBooking(passenger.token, trip._id, {
      pickup: farPickup,
      destination: HUYE,
    });
    expect(directBooking.status).toBe(409);
    expect(['detour_too_large', 'pickup_too_far']).toContain(directBooking.body.errors.reason);
  });

  it('never offers a live car whose destination would be behind the pickup', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser();

    const behind = alongRoute(0.2); // between Kigali and Kamonyi
    const res = await search(passenger.token, {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Behind', lng: behind[0], lat: behind[1] },
      passengers: 1,
    });
    expect(res.body.data.taxis).toHaveLength(0);

    const booking = await requestBooking(passenger.token, trip._id, {
      pickup: KAMONYI,
      destination: behind,
    });
    expect(booking.status).toBe(409);
    expect(booking.body.errors.reason).toBe('destination_behind_pickup');
  });

  it('hides live cars with stale location, paused requests, or non-shared trips', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser();

    const baseSearch = {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
    };

    // Location older than 60 s → stale.
    await TaxiTrip.updateOne(
      { _id: trip._id },
      { $set: { locationUpdatedAt: new Date(Date.now() - 120_000) } },
    );
    let res = await search(passenger.token, baseSearch);
    expect(res.body.data.taxis).toHaveLength(0);
    let attempt = await requestBooking(passenger.token, trip._id);
    expect(attempt.status).toBe(409);
    expect(attempt.body.errors.reason).toBe('location_stale');

    // Fresh again but the driver paused requests.
    await moveCar(driver.token, trip._id, KIGALI);
    await request(app)
      .post(`/api/taxi/driver/trips/${trip._id}/accepting`)
      .set(auth(driver.token))
      .send({ accepting: false })
      .expect(200);
    res = await search(passenger.token, baseSearch);
    expect(res.body.data.taxis).toHaveLength(0);
    attempt = await requestBooking(passenger.token, trip._id);
    expect(attempt.status).toBe(409);
    expect(attempt.body.errors.reason).toBe('not_accepting_requests');

    // Private trips are never offered for live (on-the-road) booking.
    await publishTrip(driver.token, driver.vehicleId, {
      tripType: 'private',
      privatePrice: 20000,
    });
    const privateTrip = await TaxiTrip.findOne({ tripType: 'private' });
    await goLive(driver.token, String(privateTrip!._id), KIGALI);
    res = await search(passenger.token, baseSearch);
    expect(res.body.data.taxis).toHaveLength(0);
    attempt = await requestBooking(passenger.token, String(privateTrip!._id));
    expect(attempt.status).toBe(409);
    expect(attempt.body.errors.reason).toBe('not_shared');
  });
});

/* ========================================================================== */
/*               Done means #3: a car that passed is never offered            */
/* ========================================================================== */

describe('Cars that have passed the pickup point', () => {
  it('is not offered once the car has passed, and is rejected at accept time after moving past', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, alongRoute(0.25)); // before Kamonyi (0.5)
    const passenger = await registerUser();

    const searchBody = {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
    };

    // Before the pickup: offered; passenger requests and pays.
    const before = await search(passenger.token, searchBody);
    expect(before.body.data.taxis).toHaveLength(1);

    const created = await requestBooking(passenger.token, trip._id);
    expect(created.status).toBe(201);
    const bookingId = created.body.data.booking.id;
    const depositId = created.body.data.payment.depositId;
    await markBookingPaid(bookingId, depositId);

    // The car moves PAST Kamonyi while the request is pending.
    await moveCar(driver.token, trip._id, alongRoute(0.6));

    // Done means #3: the passed car is not offered any more.
    const after = await search(passenger.token, searchBody);
    expect(after.body.data.taxis).toHaveLength(0);

    // Direct booking against it is refused.
    const direct = await requestBooking(passenger.token, trip._id);
    expect(direct.status).toBe(409);
    expect(direct.body.errors.reason).toBe('pickup_passed');

    // Accept-time re-check: the driver can no longer accept; the request
    // expires, the seats are released and the passenger is refunded.
    const accept = await request(app)
      .post(`/api/taxi/driver/bookings/${bookingId}/accept`)
      .set(auth(driver.token));
    expect(accept.status).toBe(409);
    expect(accept.body.errors.reason).toBe('pickup_passed');

    const booking = await TaxiBooking.findById(bookingId);
    expect(booking!.status).toBe('expired');
    expect(booking!.paymentStatus).toBe('refunded');

    const refund = await Refund.findOne({ taxiBooking: bookingId });
    expect(refund).toBeTruthy();
    expect(refund!.status).toBe('refunded');
    expect(refund!.paidAmount).toBe(5000);
    expect(refund!.transactionFee).toBe(94); // 5000 * 0.018791 rounded
    expect(refund!.amount).toBe(4906); // transaction fee is not refunded
    expect(refund!.amount + refund!.transactionFee + refund!.nonRefundableFare).toBe(5000);

    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);
  });

  it('offers a car sitting at the pickup point (not passed yet) but hides it once it moves beyond', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KAMONYI); // exactly at the pickup point
    const passenger = await registerUser();

    const searchBody = {
      pickup: { name: 'Kamonyi', lng: KAMONYI[0], lat: KAMONYI[1] },
      destination: { name: 'Huye', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
    };

    const atPickup = await search(passenger.token, searchBody);
    expect(atPickup.body.data.taxis).toHaveLength(1);
    expect(atPickup.body.data.taxis[0].pickupMinutes).toBe(1); // driver is right there

    // A few hundred metres past Kamonyi (beyond GPS tolerance) it has passed.
    await moveCar(driver.token, trip._id, alongRoute(0.52));
    const past = await search(passenger.token, searchBody);
    expect(past.body.data.taxis).toHaveLength(0);
  });
});

/* ========================================================================== */
/*           Done means #4: two simultaneous requests, one last seat          */
/* ========================================================================== */

describe('Concurrent requests for the last seat', () => {
  it('never oversells: exactly one of two simultaneous requests wins the last seat', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId, { seatsTotal: 4 });
    await goLive(driver.token, trip._id, KIGALI);

    // 3 of 4 seats already sold to a confirmed group.
    const group = await registerUser('Group');
    const groupBooking = await requestBooking(group.token, trip._id, {
      pickup: KIGALI,
      destination: HUYE,
      passengers: 3,
    });
    expect(groupBooking.status).toBe(201);
    await request(app)
      .post(`/api/taxi/driver/bookings/${groupBooking.body.data.booking.id}/accept`)
      .set(auth(driver.token))
      .expect(200);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);

    const alice = await registerUser('Alice');
    const bob = await registerUser('Bob');

    // Fire both requests at the same time for the single remaining seat.
    const [r1, r2] = await Promise.all([
      requestBooking(alice.token, trip._id),
      requestBooking(bob.token, trip._id),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect(loser.body.errors.reason).toBe('seats_unavailable');

    // The trip is full and only ONE pending booking exists for that seat.
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(0);
    expect(await TaxiBooking.countDocuments({ trip: trip._id, status: 'pending' })).toBe(1);
    expect(await TaxiBooking.countDocuments({ trip: trip._id })).toBe(2); // group + winner
  });

  it('releases the seat on rejection and makes it bookable again', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId, { seatsTotal: 1 });
    await goLive(driver.token, trip._id, KIGALI);

    const alice = await registerUser('Alice');
    const first = await requestBooking(alice.token, trip._id);
    expect(first.status).toBe(201);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(0);

    const rejected = await request(app)
      .post(`/api/taxi/driver/bookings/${first.body.data.booking.id}/reject`)
      .set(auth(driver.token))
      .send({ reason: 'Luggage does not fit' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.booking.status).toBe('rejected');
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);

    // The freed seat is immediately bookable by someone else.
    const bob = await registerUser('Bob');
    const second = await requestBooking(bob.token, trip._id);
    expect(second.status).toBe(201);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(0);
  });
});

/* ========================================================================== */
/*                Guest booking: auto-login on the first hire                 */
/* ========================================================================== */

describe('Guest checkout (no account needed until booking)', () => {
  it('lets a guest search and book a taxi, then signs the passenger in automatically', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);

    // 1. Search works with no Authorization header at all.
    const publicSearch = await request(app).post('/api/taxi/search').send({
      pickup: { name: 'Kigali', lng: KIGALI[0], lat: KIGALI[1] },
      destination: { name: 'Huye District', lng: HUYE[0], lat: HUYE[1] },
      passengers: 1,
    });
    expect(publicSearch.status).toBe(200);
    expect(publicSearch.body.data.taxis.length).toBeGreaterThan(0);
    // Map line for the pickup -> destination route is included.
    expect(publicSearch.body.data.previewRoute.geometry.coordinates.length).toBeGreaterThanOrEqual(2);

    // 2. A guest booking without a name is refused with a clear message.
    const noName = await request(app)
      .post('/api/taxi/bookings')
      .send(bookingBody(trip._id, { phone: '+250788999111' }));
    expect(noName.status).toBe(400);
    expect(noName.body.message).toMatch(/name/i);

    // 3. Providing the name + phone creates the booking and the account.
    const guest = await request(app)
      .post('/api/taxi/bookings')
      .send({ ...bookingBody(trip._id, { phone: '+250788999111' }), passengerName: 'Guest Rider' });
    expect(guest.status).toBe(201);
    const guestAuth = guest.body.data.auth;
    expect(guestAuth.accessToken).toBeTruthy();
    expect(guestAuth.refreshToken).toBeTruthy();
    expect(guestAuth.user.name).toBe('Guest Rider');
    expect(guestAuth.user.roles).toEqual(expect.arrayContaining(['user']));

    // 4. The returned token is a real session for the newly created passenger.
    const bookingId = guest.body.data.booking.id;
    const mine = await request(app)
      .get(`/api/taxi/bookings/${bookingId}`)
      .set(auth(guestAuth.accessToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data.booking.referenceCode).toBe(guest.body.data.booking.referenceCode);

    const createdUser = await User.findOne({ name: 'Guest Rider' });
    expect(createdUser).toBeTruthy();
    expect(createdUser!.role).toBe('user');
    expect(trip.driver).not.toBe(String(createdUser!._id));

    // 5. A signed-in passenger booking does not get new tokens.
    const signedInUser = await registerUser('Member');
    const memberBooking = await requestBooking(signedInUser.token, trip._id);
    expect(memberBooking.status).toBe(201);
    expect(memberBooking.body.data.auth).toBeUndefined();
  });
});

/* ========================================================================== */
/*                     Payments, webhooks and refund rules                    */
/* ========================================================================== */

describe('Payment confirmation and failure', () => {
  it('confirms the payment only from the provider webhook, idempotently', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser();

    const created = await requestBooking(passenger.token, trip._id);
    expect(created.status).toBe(201);
    const { booking, payment } = created.body.data;
    expect(payment.status).toBe('processing');

    // Booking status is still pending; payment status is processing.
    let db = await TaxiBooking.findById(booking.id);
    expect(db!.status).toBe('pending');
    expect(db!.paymentStatus).toBe('processing');

    // Callback: first COMPLETED marks paid; duplicates are no-ops.
    expect(await applyCallbackStatus(payment.depositId, 'COMPLETED')).toBe('paid');
    expect(await applyCallbackStatus(payment.depositId, 'COMPLETED')).toBeNull();
    db = await TaxiBooking.findById(booking.id);
    expect(db!.paymentStatus).toBe('paid');
    expect(db!.paymentHistory.map((h) => h.status)).toEqual(['pending', 'processing', 'paid']);
    // The trip request itself stays pending until the driver answers.
    expect(db!.status).toBe('pending');

    const paymentRow = await Payment.findOne({ taxiBooking: booking.id });
    expect(paymentRow!.status).toBe('paid');
    expect(paymentRow!.purpose).toBe('taxi');
    expect(paymentRow!.kind).toBe('collection');
    expect(paymentRow!.booking).toBeUndefined();
    expect(
      await Notification.countDocuments({ user: passenger.id, type: 'taxi_payment_received' }),
    ).toBe(1);
  });

  it('never marks a failed payment as paid and releases the seat', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser();

    const created = await requestBooking(passenger.token, trip._id);
    const { booking, payment } = created.body.data;
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(3);

    // Provider reports the collection FAILED.
    expect(await applyCallbackStatus(payment.depositId, 'FAILED')).toBe('failed');

    let db = await TaxiBooking.findById(booking.id);
    expect(db!.paymentStatus).toBe('failed');
    expect(db!.status).toBe('cancelled');
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);
    expect(await Refund.countDocuments({ taxiBooking: booking.id })).toBe(0);
    expect(
      await Notification.countDocuments({ user: passenger.id, type: 'taxi_payment_failed' }),
    ).toBe(1);

    // A late COMPLETED callback must not flip failed -> paid.
    expect(await applyCallbackStatus(payment.depositId, 'COMPLETED')).toBeNull();
    db = await TaxiBooking.findById(booking.id);
    expect(db!.paymentStatus).toBe('failed');
    expect(db!.status).toBe('cancelled');
    const paymentRow = await Payment.findOne({ taxiBooking: booking.id });
    expect(paymentRow!.status).toBe('failed');
    // The driver's inbox no longer shows the withdrawn request.
    const inbox = await request(app).get('/api/taxi/driver/requests').set(auth(driver.token));
    expect(inbox.body.data.requests).toHaveLength(0);
  });

  it('cancels the booking and returns the seats when payment cannot even be started', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser();

    (paymentService.initiateCollection as jest.Mock).mockRejectedValueOnce(
      new Error('Insufficient balance on the mobile money account'),
    );

    const res = await requestBooking(passenger.token, trip._id);
    expect(res.status).toBe(402);
    expect(res.body.message).toMatch(/Insufficient balance/);

    const booking = await TaxiBooking.findOne({ passenger: passenger.id });
    expect(booking).toBeTruthy();
    expect(booking!.status).toBe('cancelled');
    expect(booking!.paymentStatus).toBe('failed');
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);
    expect(await Refund.countDocuments({})).toBe(0);
  });
});

describe('Refund rules on rejection, timeout and cancellation', () => {
  async function confirmedPaidBooking(driverToken: string, driverId: string, tripId: string, passengerToken: string, opts: BookingPayloadOverrides = {}) {
    const created = await requestBooking(passengerToken, tripId, opts);
    if (created.status !== 201) throw new Error(`booking failed: ${created.status} ${JSON.stringify(created.body)}`);
    const { booking, payment } = created.body.data;
    await applyCallbackStatus(payment.depositId, 'COMPLETED');
    await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/accept`)
      .set(auth(driverToken))
      .expect(200);
    return booking.id as string;
  }

  it('refunds fare minus the transaction fee when the driver rejects a paid request', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser();

    const created = await requestBooking(passenger.token, trip._id);
    const { booking, payment } = created.body.data;
    await markBookingPaid(booking.id, payment.depositId);

    const rejected = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/reject`)
      .set(auth(driver.token))
      .send({ reason: 'Not going that far today' });
    expect(rejected.status).toBe(200);

    const db = await TaxiBooking.findById(booking.id);
    expect(db!.status).toBe('rejected');
    expect(db!.paymentStatus).toBe('refunded');
    const refund = await Refund.findOne({ taxiBooking: booking.id });
    expect(refund!.amount).toBe(4906);
    expect(refund!.transactionFee).toBe(94);
    expect(refund!.status).toBe('refunded');
    expect(paymentService.initiateRefundPayout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 4906, currency: 'RWF' }),
    );
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);

    // Passenger is told to pick another car and that the fee is not refunded.
    const notice = await Notification.findOne({
      user: passenger.id,
      type: 'taxi_request_rejected',
    });
    expect(notice!.message).toMatch(/other car|another car/i);
    expect(notice!.message).toMatch(/fee is not refundable/i);
    expect(
      await Notification.countDocuments({ user: passenger.id, type: 'taxi_refund' }),
    ).toBe(1);
  });

  it('expires unanswered live requests after 10 min, releases seats and refunds minus the fee', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId, { seatsTotal: 2 });
    await goLive(driver.token, trip._id, KIGALI); // live trip => 10-minute answer window
    const passenger = await registerUser();

    const created = await requestBooking(passenger.token, trip._id);
    const { booking, payment } = created.body.data;
    await markBookingPaid(booking.id, payment.depositId);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);

    // Before the deadline the sweeper does nothing.
    expect(await expireDueTaxiBookings(new Date(Date.now() + 300_000))).toBe(0);

    // After the 10-minute deadline the request expires.
    expect(await expireDueTaxiBookings(new Date(Date.now() + 601_000))).toBe(1);
    const db = await TaxiBooking.findById(booking.id);
    expect(db!.status).toBe('expired');
    expect(db!.paymentStatus).toBe('refunded');
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(2);
    const refund = await Refund.findOne({ taxiBooking: booking.id });
    expect(refund!.amount).toBe(4906);
    expect(refund!.reason).toBe('request_timeout');
    expect(
      await Notification.countDocuments({ user: passenger.id, type: 'taxi_request_expired' }),
    ).toBe(1);

    // Sweeping again does nothing (idempotent).
    expect(await expireDueTaxiBookings(new Date(Date.now() + 1_200_000))).toBe(0);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(2);
  });

  it('lazily expires an overdue request when read or accepted, and refunds it', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    const passenger = await registerUser();

    const created = await requestBooking(passenger.token, trip._id);
    const { booking, payment } = created.body.data;
    await markBookingPaid(booking.id, payment.depositId);

    // Simulate the deadline having passed without the sweeper having run.
    await TaxiBooking.updateOne(
      { _id: booking.id },
      { $set: { respondBy: new Date(Date.now() - 5_000) } },
    );

    const view = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(passenger.token));
    expect(view.status).toBe(200);
    expect(view.body.data.booking.status).toBe('expired');
    expect(view.body.data.booking.paymentStatus).toBe('refunded');
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);

    // Accepting an overdue request also fails and does not confirm it.
    const created2 = await requestBooking(passenger.token, trip._id);
    await TaxiBooking.updateOne(
      { _id: created2.body.data.booking.id },
      { $set: { respondBy: new Date(Date.now() - 5_000) } },
    );
    const accept = await request(app)
      .post(`/api/taxi/driver/bookings/${created2.body.data.booking.id}/accept`)
      .set(auth(driver.token));
    expect(accept.status).toBe(409);
    expect(accept.body.errors.reason).toBe('expired');
    expect((await TaxiBooking.findById(created2.body.data.booking.id))!.status).toBe('expired');
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);
  });

  it('refunds a pending cancellation in full minus the fee, but not after confirmation on a live trip', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);

    // (a) Cancel while still pending → refund minus fee.
    const p1 = await registerUser('Pending canceller');
    const first = await requestBooking(p1.token, trip._id);
    const firstId = first.body.data.booking.id;
    await markBookingPaid(firstId, first.body.data.payment.depositId);

    const cancelPending = await request(app)
      .post(`/api/taxi/bookings/${firstId}/cancel`)
      .set(auth(p1.token))
      .send({ reason: 'Changed my mind' });
    expect(cancelPending.status).toBe(200);
    expect(cancelPending.body.data.booking.status).toBe('cancelled');
    expect(cancelPending.body.data.booking.paymentStatus).toBe('refunded');
    expect(cancelPending.body.data.refund).toMatchObject({ amount: 4906, transactionFee: 94 });

    // (b) Cancel after a live driver confirmed → no refund.
    const p2 = await registerUser('Confirmed canceller');
    const secondId = await confirmedPaidBooking(driver.token, driver.id, trip._id, p2.token);
    const cancelConfirmed = await request(app)
      .post(`/api/taxi/bookings/${secondId}/cancel`)
      .set(auth(p2.token))
      .send({ reason: 'Driver was too far' });
    expect(cancelConfirmed.status).toBe(200);
    expect(cancelConfirmed.body.data.booking.status).toBe('cancelled');
    const db = await TaxiBooking.findById(secondId);
    expect(db!.paymentStatus).toBe('paid'); // retained: driver was already en route
    expect(await Refund.countDocuments({ taxiBooking: secondId })).toBe(0);
    expect(cancelConfirmed.body.data.refund).toBeNull();
    // Seats come back regardless.
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);
  });

  it('refunds a scheduled cancellation made before the late-cancel window, minus the fee', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const departureAt = tomorrowKigaliAt(10);
    const trip = await publishTrip(driver.token, driver.vehicleId, {
      departureAt: departureAt.toISOString(),
    });
    const passenger = await registerUser();
    const bookingId = await confirmedPaidBooking(driver.token, driver.id, trip._id, passenger.token, {
      pickup: KAMONYI,
      destination: HUYE,
    });

    const cancelled = await request(app)
      .post(`/api/taxi/bookings/${bookingId}/cancel`)
      .set(auth(passenger.token))
      .send({ reason: 'Plans changed' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.booking.paymentStatus).toBe('refunded');
    expect(cancelled.body.data.refund).toMatchObject({ amount: 4906, transactionFee: 94 });
  });

  it('keeps the fare on a no-show and releases the seat only after the wait time', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser();
    const bookingId = await confirmedPaidBooking(driver.token, driver.id, trip._id, passenger.token);

    // Can't report a no-show before even arriving.
    const early = await request(app)
      .post(`/api/taxi/driver/bookings/${bookingId}/no-show`)
      .set(auth(driver.token));
    expect(early.status).toBe(409);

    await request(app)
      .post(`/api/taxi/driver/bookings/${bookingId}/arrived`)
      .set(auth(driver.token))
      .expect(200);

    // Immediately after arriving is too early (10-minute wait by default).
    const tooSoon = await request(app)
      .post(`/api/taxi/driver/bookings/${bookingId}/no-show`)
      .set(auth(driver.token));
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.message).toMatch(/10 minutes/);

    // Pretend the driver has been waiting 11 minutes.
    await TaxiBooking.updateOne(
      { _id: bookingId },
      { $set: { 'timeline.arrivedAt': new Date(Date.now() - 11 * 60_000) } },
    );
    const noShow = await request(app)
      .post(`/api/taxi/driver/bookings/${bookingId}/no-show`)
      .set(auth(driver.token));
    expect(noShow.status).toBe(200);
    expect(noShow.body.data.booking.status).toBe('no_show');
    const db = await TaxiBooking.findById(bookingId);
    expect(db!.paymentStatus).toBe('paid'); // no refund
    expect(await Refund.countDocuments({ taxiBooking: bookingId })).toBe(0);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);
  });

  it('handles a breakdown after pickup with a pro-rata refund net of the fee, and before pickup in full', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);

    // --- Breakdown after pickup: passenger onboard, car has covered half the route.
    const p1 = await registerUser('Onboard passenger');
    const b1 = await confirmedPaidBooking(driver.token, driver.id, trip._id, p1.token, {
      pickup: KIGALI,
      pickupName: 'Kigali',
      destination: HUYE,
      destinationName: 'Huye',
    });
    await request(app).post(`/api/taxi/driver/bookings/${b1}/arrived`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${b1}/onboard`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${b1}/start`).set(auth(driver.token)).expect(200);
    await moveCar(driver.token, trip._id, alongRoute(0.5));

    const cancelled = await request(app)
      .post(`/api/taxi/driver/trips/${trip._id}/cancel`)
      .set(auth(driver.token))
      .send({ breakdown: true, reason: 'Engine failure' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.trip.status).toBe('cancelled');
    expect(cancelled.body.data.cancelledBookings).toBe(1);

    const db1 = await TaxiBooking.findById(b1);
    expect(db1!.status).toBe('cancelled');
    expect(db1!.paymentStatus).toBe('partially_refunded');
    const refund1 = await Refund.findOne({ taxiBooking: b1 });
    // Fare pool = 5000 - 94 fee = 4906; about half the ride was completed, so
    // roughly half the pool is refunded and half the fare is retained.
    expect(refund1!.transactionFee).toBe(94);
    expect(refund1!.amount).toBeGreaterThanOrEqual(2435);
    expect(refund1!.amount).toBeLessThanOrEqual(2470);
    expect(refund1!.nonRefundableFare).toBe(4906 - refund1!.amount);
    expect(refund1!.amount + refund1!.transactionFee + refund1!.nonRefundableFare).toBe(5000);
    expect(refund1!.amount + refund1!.transactionFee).toBeLessThan(5000); // fee never refunded

    // Refunds are not offered a second time.
    const again = await request(app)
      .post(`/api/taxi/driver/trips/${trip._id}/cancel`)
      .set(auth(driver.token))
      .send({ breakdown: true });
    expect(again.status).toBe(409);

    // --- Breakdown before pickup on another trip: full refund minus the fee.
    const trip2 = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip2._id, KIGALI);
    const p2 = await registerUser('Waiting passenger');
    const b2 = await confirmedPaidBooking(driver.token, driver.id, trip2._id, p2.token);
    const cancel2 = await request(app)
      .post(`/api/taxi/driver/trips/${trip2._id}/cancel`)
      .set(auth(driver.token))
      .send({ breakdown: true, reason: 'Flat tyre' });
    expect(cancel2.status).toBe(200);
    const db2 = await TaxiBooking.findById(b2);
    expect(db2!.status).toBe('cancelled');
    expect(db2!.paymentStatus).toBe('refunded');
    const refund2 = await Refund.findOne({ taxiBooking: b2 });
    expect(refund2!.amount).toBe(4906);
    expect(refund2!.reason).toBe('vehicle_breakdown_before_pickup');
  });

  it('does not let a passenger cancel once the trip is underway', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser();
    const bookingId = await confirmedPaidBooking(driver.token, driver.id, trip._id, passenger.token, {
      pickup: KIGALI,
      destination: HUYE,
    });
    await request(app).post(`/api/taxi/driver/bookings/${bookingId}/arrived`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${bookingId}/onboard`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${bookingId}/start`).set(auth(driver.token)).expect(200);

    const cancel = await request(app)
      .post(`/api/taxi/bookings/${bookingId}/cancel`)
      .set(auth(passenger.token));
    expect(cancel.status).toBe(409);
    expect((await TaxiBooking.findById(bookingId))!.status).toBe('in_progress');
  });
});
