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
import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import TaxiTrip from '../models/TaxiTrip';
import TaxiBooking from '../models/TaxiBooking';
import TaxiMessage from '../models/TaxiMessage';
import Payment from '../models/Payment';
import Refund from '../models/Refund';
import Notification from '../models/Notification';
import { generateAccessToken } from '../utils/jwt';
import { paymentService } from '../services/PaymentService';
import { setRoutingProvider, RoutingUnavailableError } from '../services/RoutingService';
import { expireDueTaxiBookings } from '../services/TaxiSweeperService';

const MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/katisha_taxi_driver_side_test';

type P = [number, number];
const KIGALI: P = [30.0619, -1.9441];
const HUYE: P = [29.7394, -2.5967];
const KAMONYI: P = [(KIGALI[0] + HUYE[0]) / 2, (KIGALI[1] + HUYE[1]) / 2];

function installRoutingMock() {
  setRoutingProvider({
    directions: async (waypoints) => {
      if (!Array.isArray(waypoints) || waypoints.length < 2) {
        throw new RoutingUnavailableError('At least two waypoints are required');
      }
      const coords: P[] = [];
      let distance = 0;
      for (let i = 1; i < waypoints.length; i++) {
        const a = waypoints[i - 1] as P;
        const b = waypoints[i] as P;
        const dx = (b[0] - a[0]) * 111320 * Math.cos((a[1] * Math.PI) / 180);
        const dy = (b[1] - a[1]) * 110540;
        distance += Math.hypot(dx, dy);
        if (i === 1) coords.push(a);
        coords.push(b);
      }
      return {
        geometry: { type: 'LineString' as const, coordinates: coords },
        distanceMeters: Math.round(distance),
        durationSeconds: Math.round(distance / 12),
      };
    },
  });
}

let app: express.Express;
let seq = 0;
let depositSeq = 0;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function registerUser(name = 'Passenger') {
  seq += 1;
  const username = `taxi_drv_${seq}`;
  const phone = `+25078${String(40000000 + seq)}`;
  const res = await request(app)
    .post('/api/auth/register')
    .send({ username, password: 'Pass123!', name, phone });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, id: res.body.data.user.id as string, phone, name };
}

async function makeAdmin(): Promise<string> {
  seq += 1;
  const admin = await User.create({
    username: `taxi_drv_admin_${seq}`,
    password: 'x',
    name: 'Flow Admin',
    phone: `+25079${String(40000000 + seq)}`,
    role: 'system_admin',
    roles: ['system_admin'],
  });
  return generateAccessToken({ userId: String(admin._id), role: 'system_admin' });
}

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
      plateNumber: `RAD ${String(200 + seq)} F`,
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
    plateNumber: `RAD ${String(200 + seq)} F`,
  };
}

let tripSeq = 0;

async function publishTrip(driverToken: string, vehicleId: string, overrides: Record<string, any> = {}) {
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
  if (res.status !== 201) throw new Error(`publish failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data.trip;
}

async function moveCar(driverToken: string, tripId: string, at: P) {
  const res = await request(app)
    .post(`/api/taxi/driver/trips/${tripId}/location`)
    .set(auth(driverToken))
    .send({ lng: at[0], lat: at[1], heading: 180, speedKmh: 45 });
  if (res.status !== 200) throw new Error(`location failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
}

async function goLive(driverToken: string, tripId: string, at: P = KIGALI) {
  const started = await request(app)
    .post(`/api/taxi/driver/trips/${tripId}/start`)
    .set(auth(driverToken));
  if (started.status !== 200) throw new Error(`start failed: ${started.status} ${JSON.stringify(started.body)}`);
  await moveCar(driverToken, tripId, at);
  return started.body.data.trip;
}

function installPaymentMocks() {
  jest.spyOn(paymentService, 'initiateCollection').mockImplementation(async (params: any) => {
    depositSeq += 1;
    const depositId = `drv-deposit-${depositSeq}`;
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
    return { payment, depositId };
  });
  let refundSeq = 0;
  jest.spyOn(paymentService, 'initiateRefundPayout').mockImplementation(async () => {
    refundSeq += 1;
    return { payoutId: `drv-refund-${refundSeq}`, completed: true };
  });
}

async function createBooking(
  passengerToken: string,
  tripId: string,
  overrides: { pickup?: P; destination?: P; passengers?: number } = {},
) {
  const pickup = overrides.pickup ?? KAMONYI;
  const destination = overrides.destination ?? HUYE;
  const res = await request(app)
    .post('/api/taxi/bookings')
    .set(auth(passengerToken))
    .send({
      tripId,
      pickup: { name: 'Kamonyi', lng: pickup[0], lat: pickup[1] },
      destination: { name: 'Huye', lng: destination[0], lat: destination[1] },
      passengers: overrides.passengers ?? 1,
      phone: '+250788123456',
      method: 'mom',
    });
  if (res.status !== 201) throw new Error(`booking failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data.booking;
}

async function accept(driverToken: string, bookingId: string) {
  const res = await request(app)
    .post(`/api/taxi/driver/bookings/${bookingId}/accept`)
    .set(auth(driverToken));
  if (res.status !== 200) throw new Error(`accept failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.data.booking;
}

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
  await Promise.all([
    User.deleteMany({}),
    DriverProfile.deleteMany({}),
    Vehicle.deleteMany({}),
    TaxiTrip.deleteMany({}),
    TaxiBooking.deleteMany({}),
    TaxiMessage.deleteMany({}),
    Payment.deleteMany({}),
    Refund.deleteMany({}),
    Notification.deleteMany({}),
  ]);
});

afterEach(() => {
  jest.restoreAllMocks();
});

/* ========================================================================== */
/*                        1. Driver presence / online switch                  */
/* ========================================================================== */

describe('Driver online status', () => {
  it('is saved on the server, gates the request list, and survives a fresh read', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Eric Nkurunziza' });
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser('Aline');
    const booking = await createBooking(passenger.token, trip._id);

    // New drivers start offline: the request list is empty even though a
    // pending booking is assigned to them.
    const offline = await request(app).get('/api/taxi/driver/requests').set(auth(driver.token));
    expect(offline.status).toBe(200);
    expect(offline.body.data.online).toBe(false);
    expect(offline.body.data.requests).toEqual([]);
    expect(await TaxiBooking.countDocuments({ _id: booking.id, status: 'pending' })).toBe(1);

    // Toggle online → persisted on the profile.
    const on = await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: true });
    expect(on.status).toBe(200);
    expect(on.body.data.profile.isOnline).toBe(true);
    expect(on.body.data.profile.onlineSince).toBeTruthy();
    expect(on.body.data.trips[0].acceptingRequests).toBe(true);
    const stored = await DriverProfile.findOne({ user: driver.id });
    expect(stored!.isOnline).toBe(true);

    // "Restart": a brand new request still sees the driver online + the request.
    const online = await request(app).get('/api/taxi/driver/requests').set(auth(driver.token));
    expect(online.status).toBe(200);
    expect(online.body.data.online).toBe(true);
    expect(online.body.data.requests).toHaveLength(1);
    const card = online.body.data.requests[0];
    expect(card.id).toBe(booking.id);
    expect(card.pickup.name).toBe('Kamonyi');
    expect(card.destination.name).toBe('Huye');
    expect(card.fare.driverNet).toBeGreaterThan(0);
    expect(new Date(card.respondBy).getTime()).toBeGreaterThan(Date.now());

    // Offline again → no requests listed and trips stop accepting.
    const off = await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: false });
    expect(off.status).toBe(200);
    expect(off.body.data.profile.isOnline).toBe(false);
    expect((await TaxiTrip.findById(trip._id))!.acceptingRequests).toBe(false);
    const afterOff = await request(app).get('/api/taxi/driver/requests').set(auth(driver.token));
    expect(afterOff.body.data.online).toBe(false);
    expect(afterOff.body.data.requests).toEqual([]);
  });

  it('validates the payload and rejects drivers who are not approved yet', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const bad = await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: 'yes' });
    expect(bad.status).toBe(400);

    const applicant = await registerUser('Applicant');
    const doc = 'https://uploads.katisha.test/driver-docs/doc.jpg';
    await request(app)
      .post('/api/taxi/driver/apply')
      .set(auth(applicant.token))
      .send({
        licenseNumber: 'DL-PENDING',
        nationalIdNumber: '1199000000000001',
        licenseDoc: doc,
        nationalIdDoc: doc,
        payoutPhone: applicant.phone,
      })
      .expect(201);
    const blocked = await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(applicant.token))
      .send({ online: true });
    expect(blocked.status).toBe(403);
  });

  it('resumes live trips but keeps scheduled trips scheduled when going online', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const liveTrip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, liveTrip._id, KIGALI);
    const later = await publishTrip(driver.token, driver.vehicleId, {
      departureAt: new Date(Date.now() + 3 * 3600 * 1000).toISOString(),
    });

    // Offline pauses live requests.
    await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: false })
      .expect(200);
    expect((await TaxiTrip.findById(liveTrip._id))!.acceptingRequests).toBe(false);

    await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: true })
      .expect(200);

    expect((await TaxiTrip.findById(liveTrip._id))!.acceptingRequests).toBe(true);
    const scheduled = await TaxiTrip.findById(later._id);
    expect(scheduled!.status).toBe('scheduled');
    // Still bookable for its departure day (not force-started by the switch).
    expect(scheduled!.startedAt).toBeUndefined();
  });
});

/* ========================================================================== */
/*                    2. "I've arrived" is sent exactly once                  */
/* ========================================================================== */

describe('Arrived notification', () => {
  it('notifies the rider once, records arrivedNotifiedAt and shows it to the driver', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Eric Nkurunziza' });
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser('Aline');
    const booking = await createBooking(passenger.token, trip._id);
    await accept(driver.token, booking.id);

    const first = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/arrived`)
      .set(auth(driver.token));
    expect(first.status).toBe(200);
    expect(first.body.data.booking.status).toBe('driver_arrived');
    expect(first.body.data.booking.arrivedNotifiedAt).toBeTruthy();

    const notices = await Notification.find({ user: passenger.id, type: 'taxi_driver_arrived' });
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toMatch(/arrived/i);

    // Second tap is rejected and sends no second push.
    const second = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/arrived`)
      .set(auth(driver.token));
    expect(second.status).toBe(409);
    expect(await Notification.countDocuments({ user: passenger.id, type: 'taxi_driver_arrived' })).toBe(1);

    // The driver list exposes the persisted "sent" timestamp.
    const list = await request(app).get('/api/taxi/driver/bookings').set(auth(driver.token));
    expect(list.status).toBe(200);
    const view = list.body.data.bookings.find((b: any) => b.id === booking.id);
    expect(view.arrivedNotifiedAt).toBe(first.body.data.booking.arrivedNotifiedAt);
    expect(view.status).toBe('driver_arrived');

    // The rider sees it too.
    const riderView = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(passenger.token));
    expect(riderView.status).toBe(200);
    expect(riderView.body.data.booking.arrivedNotifiedAt).toBe(first.body.data.booking.arrivedNotifiedAt);
  });
});

/* ========================================================================== */
/*                                3. Taxi chat                                */
/* ========================================================================== */

describe('Taxi chat', () => {
  it('is closed before acceptance, then supports history, idempotent send, unread and read', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Eric Nkurunziza' });
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser('Aline');
    const booking = await createBooking(passenger.token, trip._id);

    // Pending: not readable yet and cannot send.
    await request(app).get(`/api/taxi/bookings/${booking.id}/messages`).set(auth(driver.token)).expect(403);
    await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(driver.token))
      .send({ text: 'Hello' })
      .expect(409);

    await accept(driver.token, booking.id);

    // Driver sends with a clientId; a retry does not duplicate.
    const sent = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(driver.token))
      .send({ text: 'I am 2 minutes away', clientId: 'm-1' });
    expect(sent.status).toBe(201);
    expect(sent.body.data.message).toMatchObject({
      text: 'I am 2 minutes away',
      senderRole: 'driver',
      mine: true,
      readAt: null,
    });
    const retry = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(driver.token))
      .send({ text: 'I am 2 minutes away', clientId: 'm-1' });
    expect([200, 201]).toContain(retry.status);
    expect(retry.body.data.message.id).toBe(sent.body.data.message.id);
    expect(await TaxiMessage.countDocuments({ booking: booking.id })).toBe(1);

    // Passenger history: message is not mine and is unread.
    const history = await request(app).get(`/api/taxi/bookings/${booking.id}/messages`).set(auth(passenger.token));
    expect(history.status).toBe(200);
    expect(history.body.data.chatOpen).toBe(true);
    expect(history.body.data.messages).toHaveLength(1);
    expect(history.body.data.messages[0].mine).toBe(false);
    expect(history.body.data.unread).toBe(1);

    // The passenger's booking view carries the same unread badge; driver's is 0.
    const passengerBookings = await request(app).get('/api/taxi/bookings').set(auth(passenger.token));
    const passengerView = passengerBookings.body.data.bookings.find((b: any) => b.id === booking.id);
    expect(passengerView.unreadMessages).toBe(1);
    const driverBookings = await request(app).get('/api/taxi/driver/bookings').set(auth(driver.token));
    expect(driverBookings.body.data.bookings.find((b: any) => b.id === booking.id).unreadMessages).toBe(0);

    // Payload validation.
    await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(passenger.token))
      .send({ text: '   ' })
      .expect(400);
    await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(passenger.token))
      .send({ text: 'x'.repeat(1001) })
      .expect(400);

    // Passenger replies, then marks read → unread becomes 0 on both sides.
    const reply = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(passenger.token))
      .send({ text: 'Okay, waiting at the stage', clientId: 'p-1' });
    expect(reply.status).toBe(201);
    expect(reply.body.data.message.senderRole).toBe('passenger');

    const driverHistory = await request(app).get(`/api/taxi/bookings/${booking.id}/messages`).set(auth(driver.token));
    expect(driverHistory.body.data.messages).toHaveLength(2);
    expect(driverHistory.body.data.unread).toBe(1);

    const read = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages/read`)
      .set(auth(passenger.token));
    expect(read.status).toBe(200);
    expect(read.body.data.marked).toBe(1);
    const passengerAfter = await request(app)
      .get(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(passenger.token));
    expect(passengerAfter.body.data.unread).toBe(0);
    // The driver's message is marked read for the passenger (her own outgoing
    // message stays unread for the driver until he opens the chat).
    expect(
      passengerAfter.body.data.messages
        .filter((m: any) => m.senderRole === 'driver')
        .every((m: any) => m.readAt !== null),
    ).toBe(true);
    const again = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages/read`)
      .set(auth(passenger.token));
    expect(again.body.data.marked).toBe(0);

    // Outsiders cannot read or post.
    const stranger = await registerUser('Stranger');
    await request(app).get(`/api/taxi/bookings/${booking.id}/messages`).set(auth(stranger.token)).expect(404);
    await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(stranger.token))
      .send({ text: 'Hi' })
      .expect(404);
  });

  it('keeps history readable after completion but refuses new messages', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser();
    const booking = await createBooking(passenger.token, trip._id);
    await accept(driver.token, booking.id);

    await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(driver.token))
      .send({ text: 'On my way' })
      .expect(201);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/arrived`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/onboard`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/start`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/complete`).set(auth(driver.token)).expect(200);

    const history = await request(app).get(`/api/taxi/bookings/${booking.id}/messages`).set(auth(passenger.token));
    expect(history.status).toBe(200);
    expect(history.body.data.chatOpen).toBe(false);
    expect(history.body.data.messages).toHaveLength(1);

    const closed = await request(app)
      .post(`/api/taxi/bookings/${booking.id}/messages`)
      .set(auth(passenger.token))
      .send({ text: 'Thanks' });
    expect(closed.status).toBe(409);
  });
});

/* ========================================================================== */
/*                        4. Stats, profile edit, route legs                  */
/* ========================================================================== */

describe('Driver profile, stats and edit', () => {
  it('computes trips, acceptance rate and months driving from real data', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Eric Nkurunziza' });
    const trip = await publishTrip(driver.token, driver.vehicleId, { seatsTotal: 4 });
    await goLive(driver.token, trip._id, KIGALI);

    const p1 = await registerUser('P1');
    const p2 = await registerUser('P2');
    const p3 = await registerUser('P3');
    const accepted = await createBooking(p1.token, trip._id);
    const rejected = await createBooking(p2.token, trip._id);
    const expired = await createBooking(p3.token, trip._id);

    await accept(driver.token, accepted.id);
    await request(app)
      .post(`/api/taxi/driver/bookings/${rejected.id}/reject`)
      .set(auth(driver.token))
      .send({ reason: 'Too far' })
      .expect(200);

    // Force the third request past its deadline, then sweep it.
    await TaxiBooking.updateOne({ _id: expired.id }, { $set: { respondBy: new Date(Date.now() - 1000) } });
    expect(await expireDueTaxiBookings(new Date())).toBe(1);

    let profile = await request(app).get('/api/taxi/driver/profile').set(auth(driver.token));
    expect(profile.status).toBe(200);
    expect(profile.body.data.user.name).toBe('Eric Nkurunziza');
    expect(profile.body.data.stats).toMatchObject({
      tripsCompleted: 0,
      acceptanceRatePct: 33,
      acceptedRequests: 1,
      declinedOrExpired: 2,
      isOnline: false,
    });
    expect(profile.body.data.stats.monthsDriving).toBe(0);
    expect(profile.body.data.profile.ratingAvg).toBeDefined();

    // Complete the accepted trip → trips + earnings come from the real trip.
    await request(app).post(`/api/taxi/driver/bookings/${accepted.id}/arrived`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${accepted.id}/onboard`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${accepted.id}/start`).set(auth(driver.token)).expect(200);
    const completed = await request(app)
      .post(`/api/taxi/driver/bookings/${accepted.id}/complete`)
      .set(auth(driver.token));
    expect(completed.status).toBe(200);
    expect(completed.body.data.booking.status).toBe('completed');

    profile = await request(app).get('/api/taxi/driver/profile').set(auth(driver.token));
    expect(profile.body.data.stats.tripsCompleted).toBe(1);

    const earnings = await request(app).get('/api/taxi/driver/earnings').set(auth(driver.token));
    expect(earnings.status).toBe(200);
    expect(earnings.body.data.totals.trips).toBe(1);
    expect(earnings.body.data.totals.net).toBeGreaterThan(0);
    expect(earnings.body.data.today.trips).toBe(1);
    expect(earnings.body.data.recent[0].bookingId).toBe(accepted.id);
  });

  it('edits name, payout phone and photo, validating each field', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Old Name' });

    const patched = await request(app)
      .patch('/api/taxi/driver/profile')
      .set(auth(driver.token))
      .send({
        name: 'Eric Nkurunziza',
        payoutPhone: '+250788000999',
        photo: 'https://uploads.katisha.test/driver-docs/photo.jpg',
      });
    expect(patched.status).toBe(200);
    expect(patched.body.data.user.name).toBe('Eric Nkurunziza');
    expect(patched.body.data.profile.payoutPhone).toBe('+250788000999');
    expect(patched.body.data.profile.photo).toBe('https://uploads.katisha.test/driver-docs/photo.jpg');

    const fresh = await request(app).get('/api/taxi/driver/profile').set(auth(driver.token));
    expect(fresh.body.data.user.name).toBe('Eric Nkurunziza');
    expect(fresh.body.data.profile.payoutPhone).toBe('+250788000999');
    expect(fresh.body.data.profile.photo).toBe('https://uploads.katisha.test/driver-docs/photo.jpg');

    await request(app).patch('/api/taxi/driver/profile').set(auth(driver.token)).send({ name: 'X' }).expect(400);
    await request(app)
      .patch('/api/taxi/driver/profile')
      .set(auth(driver.token))
      .send({ payoutPhone: '123' })
      .expect(400);
    await request(app)
      .patch('/api/taxi/driver/profile')
      .set(auth(driver.token))
      .send({ photo: 'javascript:alert(1)' })
      .expect(400);

    // Clearing the photo is allowed.
    const cleared = await request(app)
      .patch('/api/taxi/driver/profile')
      .set(auth(driver.token))
      .send({ photo: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.profile.photo).toBeUndefined();
  });
});

describe('Driver navigation route legs', () => {
  it('returns the road route to pickup and then to the destination', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser();
    const booking = await createBooking(passenger.token, trip._id);
    await accept(driver.token, booking.id);

    const toPickup = await request(app)
      .get(`/api/taxi/driver/bookings/${booking.id}/route?leg=pickup`)
      .set(auth(driver.token));
    expect(toPickup.status).toBe(200);
    expect(toPickup.body.data.leg).toBe('pickup');
    expect(toPickup.body.data.geometry.type).toBe('LineString');
    expect(toPickup.body.data.geometry.coordinates.length).toBeGreaterThanOrEqual(2);
    expect(toPickup.body.data.minutes).toBeGreaterThanOrEqual(1);
    expect(toPickup.body.data.distanceMeters).toBeGreaterThan(0);

    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/arrived`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/onboard`).set(auth(driver.token)).expect(200);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/start`).set(auth(driver.token)).expect(200);

    const toDestination = await request(app)
      .get(`/api/taxi/driver/bookings/${booking.id}/route`)
      .set(auth(driver.token));
    expect(toDestination.status).toBe(200);
    expect(toDestination.body.data.leg).toBe('destination');
    expect(toDestination.body.data.geometry.coordinates.length).toBeGreaterThanOrEqual(2);

    // Another driver cannot read this booking's route.
    const other = await makeApprovedDriver(admin);
    await request(app)
      .get(`/api/taxi/driver/bookings/${booking.id}/route`)
      .set(auth(other.token))
      .expect(404);
  });

  it('explains when the car has not shared a live position yet', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId); // scheduled, not started
    const passenger = await registerUser();
    const booking = await createBooking(passenger.token, trip._id);
    await accept(driver.token, booking.id);

    const res = await request(app)
      .get(`/api/taxi/driver/bookings/${booking.id}/route?leg=pickup`)
      .set(auth(driver.token));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/live location/i);
  });
});

/* ========================================================================== */
/*                      5. Two drivers, one request race                      */
/* ========================================================================== */

describe('Accepting a request', () => {
  it('only the assigned driver can accept, and concurrent accepts produce one winner', async () => {
    const admin = await makeAdmin();
    const driverA = await makeApprovedDriver(admin, { name: 'Driver A' });
    const driverB = await makeApprovedDriver(admin, { name: 'Driver B' });
    const tripA = await publishTrip(driverA.token, driverA.vehicleId, { seatsTotal: 4 });
    await goLive(driverA.token, tripA._id, KIGALI);
    const passenger = await registerUser();

    const booking = await createBooking(passenger.token, tripA._id);

    // Driver B does not own this request and can never accept it.
    const foreign = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/accept`)
      .set(auth(driverB.token));
    expect(foreign.status).toBe(404);

    // Two simultaneous accepts by the assigned driver: exactly one wins.
    const [first, second] = await Promise.all([
      request(app).post(`/api/taxi/driver/bookings/${booking.id}/accept`).set(auth(driverA.token)),
      request(app).post(`/api/taxi/driver/bookings/${booking.id}/accept`).set(auth(driverA.token)),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);

    const stored = await TaxiBooking.findById(booking.id);
    expect(stored!.status).toBe('confirmed');
    expect((stored!.statusHistory ?? []).filter((h) => h.status === 'confirmed')).toHaveLength(1);
    // Only one seat was taken.
    expect((await TaxiTrip.findById(tripA._id))!.seatsAvailable).toBe(3);

    // The winner's request list no longer contains the request.
    await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driverA.token))
      .send({ online: true })
      .expect(200);
    const list = await request(app).get('/api/taxi/driver/requests').set(auth(driverA.token));
    expect(list.body.data.requests).toEqual([]);
  });

  it('drops requests that were cancelled by the passenger or taken', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    await request(app)
      .patch('/api/taxi/driver/status')
      .set(auth(driver.token))
      .send({ online: true })
      .expect(200);

    const p1 = await registerUser('Cancel me');
    const p2 = await registerUser('Expire me');
    const cancelled = await createBooking(p1.token, trip._id);
    const expiring = await createBooking(p2.token, trip._id);
    await TaxiBooking.updateOne({ _id: expiring.id }, { $set: { respondBy: new Date(Date.now() - 1000) } });

    await request(app)
      .post(`/api/taxi/bookings/${cancelled.id}/cancel`)
      .set(auth(p1.token))
      .send({ reason: 'Changed my mind' })
      .expect(200);

    const list = await request(app).get('/api/taxi/driver/requests').set(auth(driver.token));
    expect(list.status).toBe(200);
    expect(list.body.data.requests).toEqual([]);
    expect((await TaxiBooking.findById(cancelled.id))!.status).toBe('cancelled');
    expect((await TaxiBooking.findById(expiring.id))!.status).toBe('expired');
  });
});

/* ========================================================================== */
/*                    6. Driver "start coming" (en-route)                     */
/* ========================================================================== */

describe('Driver starts heading to pickup', () => {
  it('records enRouteAt once, notifies the rider, and refuses other statuses', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin, { name: 'Eric Nkurunziza' });
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser('Aline');
    const booking = await createBooking(passenger.token, trip._id);

    // Not accepted yet -> cannot start coming.
    const tooEarly = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/en-route`)
      .set(auth(driver.token));
    expect(tooEarly.status).toBe(409);

    await accept(driver.token, booking.id);
    const first = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/en-route`)
      .set(auth(driver.token));
    expect(first.status).toBe(200);
    expect(first.body.data.booking.status).toBe('confirmed');
    expect(first.body.data.booking.enRouteAt).toBeTruthy();

    const notices = await Notification.find({ user: passenger.id, type: 'taxi_driver_en_route' });
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toMatch(/on the way/i);
    expect(notices[0].message).toMatch(/Eric Nkurunziza/);

    // Idempotent: second tap keeps the timestamp and sends no second push.
    const second = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/en-route`)
      .set(auth(driver.token));
    expect(second.status).toBe(200);
    expect(second.body.data.booking.enRouteAt).toBe(first.body.data.booking.enRouteAt);
    expect(await Notification.countDocuments({ user: passenger.id, type: 'taxi_driver_en_route' })).toBe(1);

    // The rider's view exposes it too.
    const rider = await request(app)
      .get(`/api/taxi/bookings/${booking.id}`)
      .set(auth(passenger.token));
    expect(rider.body.data.booking.enRouteAt).toBe(first.body.data.booking.enRouteAt);
  });
});

/* ========================================================================== */
/*       7. Start journey after arrival + auto-complete at destination        */
/* ========================================================================== */

describe('Start journey after arrival and automatic completion at destination', () => {
  it('starts the journey straight from driver_arrived, then auto-completes when the car reaches the destination', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser('Aline');
    const booking = await createBooking(passenger.token, trip._id);
    await accept(driver.token, booking.id);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/arrived`).set(auth(driver.token)).expect(200);

    // One tap "Start journey": driver_arrived -> passenger_onboard -> in_progress.
    const started = await request(app)
      .post(`/api/taxi/driver/bookings/${booking.id}/start`)
      .set(auth(driver.token));
    expect(started.status).toBe(200);
    expect(started.body.data.booking.status).toBe('in_progress');
    const db = await TaxiBooking.findById(booking.id);
    expect(db!.status).toBe('in_progress');
    expect(db!.timeline?.pickedUpAt).toBeTruthy();
    expect(db!.timeline?.startedAt).toBeTruthy();
    expect(db!.statusHistory.map((h: any) => h.status)).toEqual(
      expect.arrayContaining(['passenger_onboard', 'in_progress']),
    );
    const startedNotice = await Notification.findOne({ user: passenger.id, type: 'taxi_trip_started' });
    expect(startedNotice).toBeTruthy();

    // Halfway there: still in progress.
    const midway = await moveCar(driver.token, trip._id, KAMONYI);
    expect(midway.body.data.autoCompletedBookingIds).toEqual([]);
    expect((await TaxiBooking.findById(booking.id))!.status).toBe('in_progress');

    // Reaching the destination (within the 250 m radius) completes it automatically.
    const arrived = await moveCar(driver.token, trip._id, HUYE);
    expect(arrived.body.data.autoCompletedBookingIds).toEqual([String(booking.id)]);
    const completed = await TaxiBooking.findById(booking.id);
    expect(completed!.status).toBe('completed');
    expect(completed!.timeline?.completedAt).toBeTruthy();
    const history = completed!.statusHistory.find((h: any) => h.status === 'completed');
    expect(history?.byRole).toBe('system');
    expect(history?.reason).toMatch(/destination/i);

    const doneNotice = await Notification.findOne({ user: passenger.id, type: 'taxi_trip_completed' });
    expect(doneNotice).toBeTruthy();
    expect(doneNotice!.title).toMatch(/Trip completed/i);
    expect(doneNotice!.message).toMatch(/Huye/);

    const profile = await DriverProfile.findOne({ user: driver.id });
    expect(profile!.tripsCompleted).toBe(1);

    // Further location updates do not double-complete or double-count.
    const again = await moveCar(driver.token, trip._id, HUYE);
    expect(again.body.data.autoCompletedBookingIds).toEqual([]);
    expect((await DriverProfile.findOne({ user: driver.id }))!.tripsCompleted).toBe(1);
  });

  it('does not auto-complete a booking that has not been started', async () => {
    const admin = await makeAdmin();
    const driver = await makeApprovedDriver(admin);
    const trip = await publishTrip(driver.token, driver.vehicleId);
    await goLive(driver.token, trip._id, KIGALI);
    const passenger = await registerUser('Bob');
    const booking = await createBooking(passenger.token, trip._id);
    await accept(driver.token, booking.id);
    await request(app).post(`/api/taxi/driver/bookings/${booking.id}/arrived`).set(auth(driver.token)).expect(200);

    const res = await moveCar(driver.token, trip._id, HUYE);
    expect(res.body.data.autoCompletedBookingIds).toEqual([]);
    expect((await TaxiBooking.findById(booking.id))!.status).toBe('driver_arrived');
  });
});
