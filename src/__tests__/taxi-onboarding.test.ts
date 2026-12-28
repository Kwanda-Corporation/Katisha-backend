process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.GOOGLE_CLIENT_ID = '';
process.env.NODE_ENV = 'test';
process.env.PAYMENT_ENV = 'sandbox';

import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import routes from '../routes';
import User from '../models/User';
import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import TaxiTrip from '../models/TaxiTrip';
import Notification from '../models/Notification';
import AuditLog from '../models/AuditLog';
import SystemSetting from '../models/SystemSetting';
import { generateAccessToken } from '../utils/jwt';
import {
  RoutingUnavailableError,
  setRoutingProvider,
} from '../services/RoutingService';

const MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/katisha_taxi_onboard_test';

let app: express.Express;
let seq = 0;

const KIGALI = { lng: 30.0619, lat: -1.9441 };
const HUYE = { lng: 29.7394, lat: -2.5967 };
const TOMORROW = () => new Date(Date.now() + 24 * 3600 * 1000).toISOString();

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function registerUser(name = 'Passenger') {
  seq += 1;
  const username = `taxi_onb_${seq}`;
  const res = await request(app)
    .post('/api/auth/register')
    .send({
      username,
      password: 'Pass123!',
      name,
      phone: `+25078${String(20000000 + seq)}`,
    });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { token: res.body.data.accessToken as string, id: res.body.data.user.id as string };
}

async function makeAdmin(): Promise<string> {
  seq += 1;
  const admin = await User.create({
    username: `taxi_admin_${seq}`,
    password: 'x',
    name: 'System Admin',
    phone: `+25079${String(20000000 + seq)}`,
    role: 'system_admin',
    roles: ['system_admin'],
  });
  return generateAccessToken({ userId: String(admin._id), role: 'system_admin' });
}

async function uploadDoc(token: string, filename = 'document.jpg') {
  const res = await request(app)
    .post('/api/taxi/driver/documents')
    .set(auth(token))
    .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), {
      filename,
      contentType: 'image/jpeg',
    });
  return res;
}

async function applyDriver(token: string) {
  const licence = await uploadDoc(token, 'licence.jpg');
  const id = await uploadDoc(token, 'id.jpg');
  const res = await request(app)
    .post('/api/taxi/driver/apply')
    .set(auth(token))
    .send({
      licenseNumber: 'DL-12345',
      nationalIdNumber: '1199080012345678',
      licenseDoc: licence.body.data.url,
      nationalIdDoc: id.body.data.url,
      payoutPhone: '+250788111222',
    });
  return { res, licenceUrl: licence.body.data.url as string, idUrl: id.body.data.url as string };
}

async function registerVehicle(token: string, plateNumber: string) {
  const doc = await uploadDoc(token, 'car-doc.jpg');
  const url = doc.body.data.url as string;
  return request(app)
    .post('/api/taxi/driver/vehicles')
    .set(auth(token))
    .send({
      make: 'Toyota',
      modelName: 'RAV4',
      year: 2021,
      color: 'Silver',
      plateNumber,
      seats: 4,
      carType: 'comfort',
      photo: url,
      documents: { registration: url, insurance: url, inspection: url },
    });
}

function tripPayload(vehicleId: string, overrides: Record<string, any> = {}) {
  return {
    vehicleId,
    tripType: 'shared',
    originName: 'Kigali',
    destinationName: 'Huye',
    origin: KIGALI,
    destination: HUYE,
    departureAt: TOMORROW(),
    seatsTotal: 4,
    pricePerSeat: 5000,
    ...overrides,
  };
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
}, 10000);

beforeEach(async () => {
  setRoutingProvider({
    directions: async (waypoints) => ({
      geometry: { type: 'LineString', coordinates: waypoints },
      distanceMeters: 135000,
      durationSeconds: 9000,
    }),
  });
  await Promise.all([
    User.deleteMany({}),
    DriverProfile.deleteMany({}),
    Vehicle.deleteMany({}),
    TaxiTrip.deleteMany({}),
    Notification.deleteMany({}),
    AuditLog.deleteMany({}),
    SystemSetting.deleteMany({}),
  ]);
});

describe('Driver onboarding', () => {
  it('lets a passenger apply, grants the driver role, and blocks publishing until approval', async () => {
    const passenger = await registerUser('Alice');

    // Applying requires uploaded licence + ID documents.
    const missingDocs = await request(app)
      .post('/api/taxi/driver/apply')
      .set(auth(passenger.token))
      .send({ licenseNumber: 'DL-1', nationalIdNumber: '1199' });
    expect(missingDocs.status).toBe(400);

    const { res: applied } = await applyDriver(passenger.token);
    expect(applied.status).toBe(201);
    expect(applied.body.data.profile.status).toBe('pending');
    expect(applied.body.data.user.roles).toEqual(expect.arrayContaining(['user', 'driver']));

    // Role was persisted on the account.
    const dbUser = await User.findById(passenger.id);
    expect(dbUser!.roles).toEqual(expect.arrayContaining(['user', 'driver']));

    // Profile endpoint shows the pending application.
    const profile = await request(app)
      .get('/api/taxi/driver/profile')
      .set(auth(passenger.token));
    expect(profile.status).toBe(200);
    expect(profile.body.data.profile.status).toBe('pending');
    expect(profile.body.data.vehicles).toEqual([]);

    // A pending driver may register a vehicle, but cannot publish trips yet.
    const vehicleRes = await registerVehicle(passenger.token, 'RAD 111 A');
    expect(vehicleRes.status).toBe(201);
    expect(vehicleRes.body.data.vehicle.status).toBe('pending');
    expect(vehicleRes.body.data.vehicle.ownerType).toBe('driver');

    const publish = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(passenger.token))
      .send(tripPayload(vehicleRes.body.data.vehicle._id));
    expect(publish.status).toBe(403);
    expect(publish.body.message).toMatch(/not approved/i);

    // Applying while already pending updates the same application.
    const again = await applyDriver(passenger.token);
    expect(again.res.status).toBe(200);
    expect(await DriverProfile.countDocuments({ user: passenger.id })).toBe(1);
  });

  it('rejects unauthenticated document uploads and vehicle registration without an application', async () => {
    const anon = await request(app)
      .post('/api/taxi/driver/documents')
      .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), {
        filename: 'x.jpg',
        contentType: 'image/jpeg',
      });
    expect(anon.status).toBe(401);

    // A plain passenger does not have the driver role yet.
    const passenger = await registerUser('Bob');
    const vehicle = await registerVehicle(passenger.token, 'RAD 222 B');
    expect(vehicle.status).toBe(403);
  });

  it('prevents duplicate plate numbers across drivers', async () => {
    const a = await registerUser('A');
    const b = await registerUser('B');
    await applyDriver(a.token);
    await applyDriver(b.token);

    expect((await registerVehicle(a.token, 'RAC 333 C')).status).toBe(201);
    const dup = await registerVehicle(b.token, 'rac 333 c');
    expect(dup.status).toBe(409);
    expect(dup.body.message).toMatch(/plate number/i);
  });
});

describe('Admin review, approval and trip publishing', () => {
  async function approvedDriverWithCar() {
    const passenger = await registerUser('Driver Dan');
    await applyDriver(passenger.token);
    const vehicleRes = await registerVehicle(passenger.token, 'RAD 444 D');
    const adminToken = await makeAdmin();

    const profile = await DriverProfile.findOne({ user: passenger.id });
    const vehicleId = vehicleRes.body.data.vehicle._id as string;

    const driverApproval = await request(app)
      .patch(`/api/taxi/admin/drivers/${profile!._id}/review`)
      .set(auth(adminToken))
      .send({ action: 'approve', note: 'Documents verified' });
    const vehicleApproval = await request(app)
      .patch(`/api/taxi/admin/vehicles/${vehicleId}/review`)
      .set(auth(adminToken))
      .send({ action: 'approve' });

    return {
      token: passenger.token,
      userId: passenger.id,
      adminToken,
      profileId: String(profile!._id),
      vehicleId,
      driverApproval,
      vehicleApproval,
    };
  }

  it('lets only a system admin review applications and records the decision', async () => {
    const passenger = await registerUser('Applicant');
    const { res: applied } = await applyDriver(passenger.token);
    const profileId = applied.body.data.profile._id;
    await registerVehicle(passenger.token, 'RAD 555 E');

    // Non-admins are refused.
    const forbidden = await request(app)
      .get('/api/taxi/admin/drivers')
      .set(auth(passenger.token));
    expect(forbidden.status).toBe(403);

    const adminToken = await makeAdmin();
    const list = await request(app)
      .get('/api/taxi/admin/drivers?status=pending')
      .set(auth(adminToken));
    expect(list.status).toBe(200);
    expect(list.body.data.drivers).toHaveLength(1);
    expect(list.body.data.drivers[0].vehicles).toHaveLength(1);
    expect(list.body.data.drivers[0].user.phone).toBeTruthy();

    // Rejection needs a reason.
    const noReason = await request(app)
      .patch(`/api/taxi/admin/drivers/${profileId}/review`)
      .set(auth(adminToken))
      .send({ action: 'reject' });
    expect(noReason.status).toBe(400);

    // Reject with reason -> notification + audit log, driver still cannot publish.
    const rejected = await request(app)
      .patch(`/api/taxi/admin/drivers/${profileId}/review`)
      .set(auth(adminToken))
      .send({ action: 'reject', reason: 'Licence photo is unreadable' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.profile.status).toBe('rejected');
    expect(rejected.body.data.profile.rejectionReason).toBe('Licence photo is unreadable');

    const rejectionNotice = await Notification.findOne({
      user: passenger.id,
      type: 'taxi_driver_rejected',
    });
    expect(rejectionNotice).toBeTruthy();
    expect(await AuditLog.countDocuments({ action: 'taxi_driver_rejected' })).toBe(1);

    const vehicleRes = await Vehicle.findOne({ owner: passenger.id });
    const tryPublish = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(passenger.token))
      .send(tripPayload(String(vehicleRes!._id)));
    expect(tryPublish.status).toBe(403);

    // The rejected driver can fix the documents and re-apply.
    const reapply = await applyDriver(passenger.token);
    expect(reapply.res.status).toBe(200);
    expect(reapply.res.body.data.profile.status).toBe('pending');

    // Approve -> notification + audit, and approving twice is refused.
    const approved = await request(app)
      .patch(`/api/taxi/admin/drivers/${profileId}/review`)
      .set(auth(adminToken))
      .send({ action: 'approve' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.profile.status).toBe('approved');
    expect(
      await Notification.countDocuments({ user: passenger.id, type: 'taxi_driver_approved' }),
    ).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'taxi_driver_approved' })).toBe(1);

    const twice = await request(app)
      .patch(`/api/taxi/admin/drivers/${profileId}/review`)
      .set(auth(adminToken))
      .send({ action: 'approve' });
    expect(twice.status).toBe(409);
  });

  it('publishes a trip only for an approved driver with an approved car, storing road geometry', async () => {
    const ctx = await approvedDriverWithCar();
    expect(ctx.driverApproval.status).toBe(200);
    expect(ctx.vehicleApproval.status).toBe(200);

    const res = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(ctx.token))
      .send(tripPayload(ctx.vehicleId));
    expect(res.status).toBe(201);
    const trip = res.body.data.trip;
    expect(trip.status).toBe('scheduled');
    expect(trip.tripType).toBe('shared');
    expect(trip.seatsTotal).toBe(4);
    expect(trip.seatsAvailable).toBe(4);
    expect(trip.pricePerSeat).toBe(5000);
    expect(trip.ownerType).toBe('driver');
    expect(String(trip.owner)).toBe(ctx.userId);
    expect(String(trip.driver)).toBe(ctx.userId);
    expect(trip.route.geometry.type).toBe('LineString');
    expect(trip.route.geometry.coordinates).toEqual([
      [KIGALI.lng, KIGALI.lat],
      [HUYE.lng, HUYE.lat],
    ]);
    expect(trip.route.distanceMeters).toBe(135000);
    expect(trip.route.durationSeconds).toBe(9000);

    // The driver sees the trip in their own list and by id.
    const list = await request(app).get('/api/taxi/driver/trips').set(auth(ctx.token));
    expect(list.status).toBe(200);
    expect(list.body.data.trips).toHaveLength(1);
    expect(list.body.data.trips[0].vehicle.plateNumber).toBe('RAD 444 D');

    const one = await request(app)
      .get(`/api/taxi/driver/trips/${trip._id}`)
      .set(auth(ctx.token));
    expect(one.status).toBe(200);
  });

  it('enforces validation and ownership on published trips', async () => {
    const ctx = await approvedDriverWithCar();

    // Private trips need a whole-vehicle price.
    const noPrivatePrice = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(ctx.token))
      .send(tripPayload(ctx.vehicleId, { tripType: 'private' }));
    expect(noPrivatePrice.status).toBe(400);

    const okPrivate = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(ctx.token))
      .send(tripPayload(ctx.vehicleId, { tripType: 'private', privatePrice: 20000 }));
    expect(okPrivate.status).toBe(201);
    expect(okPrivate.body.data.trip.privatePrice).toBe(20000);

    // More seats than the car has.
    const tooManySeats = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(ctx.token))
      .send(tripPayload(ctx.vehicleId, { seatsTotal: 5 }));
    expect(tooManySeats.status).toBe(400);

    // Departure in the past.
    const past = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(ctx.token))
      .send(
        tripPayload(ctx.vehicleId, {
          departureAt: new Date(Date.now() - 3600_000).toISOString(),
        }),
      );
    expect(past.status).toBe(400);

    // Another driver cannot use this vehicle.
    const other = await registerUser('Other driver');
    await applyDriver(other.token);
    await registerVehicle(other.token, 'RAD 999 Z');
    const otherAdminApproval = await request(app)
      .patch(`/api/taxi/admin/drivers/${(await DriverProfile.findOne({ user: other.id }))!._id}/review`)
      .set(auth(ctx.adminToken))
      .send({ action: 'approve' });
    expect(otherAdminApproval.status).toBe(200);
    const foreignVehicle = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(other.token))
      .send(tripPayload(ctx.vehicleId));
    expect(foreignVehicle.status).toBe(404);

    // Trips are private to their driver.
    const published = okPrivate.body.data.trip;
    const peek = await request(app)
      .get(`/api/taxi/driver/trips/${published._id}`)
      .set(auth(other.token));
    expect(peek.status).toBe(404);
  });

  it('refuses to publish a trip when the routing provider is unavailable', async () => {
    const ctx = await approvedDriverWithCar();
    setRoutingProvider({
      directions: async () => {
        throw new RoutingUnavailableError();
      },
    });

    const res = await request(app)
      .post('/api/taxi/driver/trips')
      .set(auth(ctx.token))
      .send(tripPayload(ctx.vehicleId));
    expect(res.status).toBe(503);
    expect(await TaxiTrip.countDocuments()).toBe(0);
  });

  it('exposes public taxi rules without leaking the commission rate', async () => {
    const res = await request(app).get('/api/taxi/config');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      maxDetourKm: 2,
      acceptWindowLiveSec: 600,
      acceptWindowScheduledSec: 600,
      locationStaleSec: 60,
      freeCancelBeforeMin: 60,
    });
    expect(res.body.data.commissionRatePct).toBeUndefined();
  });
});
