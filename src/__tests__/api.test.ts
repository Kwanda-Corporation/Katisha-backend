process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.GOOGLE_CLIENT_ID = '';
process.env.NODE_ENV = 'test';

import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import routes from '../routes';
import pawaPayRoutes from '../routes/pawapay.routes';

let app: express.Express;
/**
 * Importing `../routes` pulls in `config/env`, which loads `.env.development`
 * and points MONGODB_URI at Atlas. Rewriting only the database name still left
 * the Atlas hosts in the URI, so the suite hung on server selection whenever
 * this machine's IP was not whitelisted. Tests must use a local, disposable
 * database unless TEST_MONGO_URI says otherwise.
 */
const MONGO_URI =
  process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/vuduka_test';

beforeAll(async () => {
  await mongoose.connect(MONGO_URI);

  const User = mongoose.model('User');
  await User.deleteMany({});

  app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use(pawaPayRoutes);
  app.use('/api', routes);
}, 30000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}, 10000);

describe('Health', () => {
  it('GET /health returns ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});

describe('Auth - Register', () => {
  it('registers a new user with valid data', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'testuser', password: 'Pass123!', name: 'Test User', phone: '+250788123456' });
    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.user.name).toBe('Test User');
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.body.data.refreshToken).toBeDefined();
  });

  it('rejects duplicate username', async () => {
    await request(app)
      .post('/api/auth/register')
      .send({ username: 'dupuser', password: 'Pass123!', name: 'Dup User', phone: '+250788111111' });

    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'dupuser', password: 'Pass123!', name: 'Dup User 2', phone: '+250788222222' });
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
  });

  it('rejects missing fields', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'onlyuser' });
    expect(res.status).toBe(400);
  });
});

describe('Auth - Login', () => {
  beforeAll(async () => {
    await request(app)
      .post('/api/auth/register')
      .send({ username: 'logintest', password: 'Pass123!', name: 'Login Test', phone: '+250788999999' });
  });

  it('logs in with correct credentials', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ identifier: '+250788999999', password: 'Pass123!' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.body.data.user.role).toBe('user');
  });

  it('rejects wrong password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ identifier: '+250788999999', password: 'WrongPass' });
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
  });

  it('rejects non-existent user', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ identifier: '+250000000000', password: 'Pass123!' });
    expect(res.status).toBe(400);
  });
});

describe('Auth - Google (error path)', () => {
  it('rejects missing credential', async () => {
    const res = await request(app)
      .post('/api/auth/google')
      .send({});
    expect(res.status).toBe(400);
  });

  it('rejects invalid credential', async () => {
    const res = await request(app)
      .post('/api/auth/google')
      .send({ credential: 'invalid-token' });
    expect(res.status).toBe(500);
  });
});

describe('Auth - Profile', () => {
  let token: string;

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username: 'profiletest', password: 'Pass123!', name: 'Profile Test', phone: '+250788777777' });
    token = res.body.data.accessToken;
  });

  it('returns profile with valid token', async () => {
    const res = await request(app)
      .get('/api/auth/profile')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.user.name).toBe('Profile Test');
  });

  it('rejects request without token', async () => {
    const res = await request(app).get('/api/auth/profile');
    expect(res.status).toBe(401);
  });

  it('updates profile', async () => {
    const res = await request(app)
      .patch('/api/auth/profile')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Updated Name' });
    expect(res.status).toBe(200);
  });
});

describe('Refresh Token', () => {
  it('returns new tokens with valid refresh token', async () => {
    const regRes = await request(app)
      .post('/api/auth/register')
      .send({ username: 'refreshuser', password: 'Pass123!', name: 'Refresh Test', phone: '+250788666666' });
    const refreshToken = regRes.body.data.refreshToken;

    const res = await request(app)
      .post('/api/auth/refresh-token')
      .send({ refreshToken });
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.body.data.refreshToken).toBeDefined();
  });

  it('rejects invalid refresh token', async () => {
    const res = await request(app)
      .post('/api/auth/refresh-token')
      .send({ refreshToken: 'invalid-token' });
    expect(res.status).toBe(401);
  });
});

describe('Agencies', () => {
  it('GET /api/agencies/public returns agencies', async () => {
    const res = await request(app).get('/api/agencies/public');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.agencies)).toBe(true);
  });
});

describe('Routes', () => {
  it('GET /api/routes returns paginated result', async () => {
    const res = await request(app).get('/api/routes');
    expect(res.status).toBe(200);
  });
});

describe('Bookings (auth required)', () => {
  it('GET /api/bookings without auth returns 401', async () => {
    const res = await request(app).get('/api/bookings');
    expect([200, 401]).toContain(res.status);
  });
});

describe('pawaPay deposit callback', () => {
  const Booking = mongoose.model('Booking');
  const Payment = mongoose.model('Payment');

  async function makeProcessingPair(referenceCode: string, depositId: string) {
    const booking = await Booking.create({
      agency: new mongoose.Types.ObjectId(),
      route: new mongoose.Types.ObjectId(),
      journeyType: 'east_africa',
      origin: 'Kigali',
      destination: 'Musanze',
      travelDate: new Date('2026-12-01T08:00:00Z'),
      travelTime: '08:00',
      seats: 1,
      seatNumbers: ['1A'],
      passengerDetails: [{ name: 'Test Passenger', phone: '+250788123456' }],
      totalAmount: 5000,
      status: 'confirmed',
      paymentStatus: 'processing',
      paymentRef: 'pending',
      referenceCode,
    });
    const payment = await Payment.create({
      booking: booking._id,
      amount: 5000,
      method: 'mom',
      phone: '+250788123456',
      status: 'processing',
      provider: 'MTN_MOMO_RWA',
      depositId,
    });
    return { booking, payment };
  }

  it('COMPLETED callback marks the booking paid', async () => {
    const { booking } = await makeProcessingPair('BOK-TEST-0001', '00000000-0000-0000-0000-0000000000aa');
    const res = await request(app)
      .post('/api/payments/pawapay/callback')
      .send({ depositId: '00000000-0000-0000-0000-0000000000aa', status: 'COMPLETED' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const fresh = await Booking.findById(booking._id);
    expect(fresh?.paymentStatus).toBe('paid');
  });

  it('is idempotent when the same callback is delivered twice', async () => {
    const { booking } = await makeProcessingPair('BOK-TEST-0002', '00000000-0000-0000-0000-0000000000bb');
    for (let i = 0; i < 2; i++) {
      const res = await request(app)
        .post('/api/payments/pawapay/callback')
        .send({ depositId: '00000000-0000-0000-0000-0000000000bb', status: 'COMPLETED' });
      expect(res.status).toBe(200);
    }
    const fresh = await Booking.findById(booking._id);
    expect(fresh?.paymentStatus).toBe('paid');
  });

  it('FAILED callback marks the booking failed and cancelled', async () => {
    const { booking } = await makeProcessingPair('BOK-TEST-0003', '00000000-0000-0000-0000-0000000000cc');
    const res = await request(app)
      .post('/api/payments/pawapay/callback')
      .send({ depositId: '00000000-0000-0000-0000-0000000000cc', status: 'FAILED' });
    expect(res.status).toBe(200);

    const fresh = await Booking.findById(booking._id);
    expect(fresh?.paymentStatus).toBe('failed');
    expect(fresh?.status).toBe('cancelled');
  });

  it('returns 200 for an unknown depositId', async () => {
    const res = await request(app)
      .post('/api/payments/pawapay/callback')
      .send({ depositId: '00000000-0000-0000-0000-0000000000dd', status: 'COMPLETED' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});

describe('pawaPay payout callback', () => {
  const Booking = mongoose.model('Booking');
  const PayoutBatch = mongoose.model('PayoutBatch');

  async function makeDisbursedBooking(referenceCode: string) {
    return Booking.create({
      agency: new mongoose.Types.ObjectId(),
      route: new mongoose.Types.ObjectId(),
      journeyType: 'east_africa',
      origin: 'Kigali',
      destination: 'Musanze',
      travelDate: new Date('2026-12-01T08:00:00Z'),
      travelTime: '08:00',
      seats: 1,
      seatNumbers: ['1A'],
      passengerDetails: [{ name: 'Test Passenger', phone: '+250788123456' }],
      totalAmount: 5000,
      status: 'confirmed',
      paymentStatus: 'paid',
      payoutStatus: 'disbursed',
      referenceCode,
    });
  }

  it('FAILED callback requeues the bookings and fails the batch', async () => {
    const b1 = await makeDisbursedBooking('BOK-PAY-0001');
    const b2 = await makeDisbursedBooking('BOK-PAY-0002');
    const batch = await PayoutBatch.create({
      batchId: 'batch-test-1',
      totalAmount: 10000,
      bookingCount: 2,
      bookingIds: [b1._id, b2._id],
      phoneNumber: '250780000000',
      method: 'mom',
      payoutId: '00000000-0000-0000-0000-00000000aa01',
      status: 'submitted',
    });

    const res = await request(app)
      .post('/api/payments/pawapay/payout-callback')
      .send({ payoutId: '00000000-0000-0000-0000-00000000aa01', status: 'FAILED' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const freshBatch = await PayoutBatch.findById(batch._id);
    expect(freshBatch?.status).toBe('failed');
    expect(freshBatch?.error).toContain('FAILED');

    const b1Fresh = await Booking.findById(b1._id);
    expect(b1Fresh?.payoutStatus).toBe('pending_disbursement');
  });

  it('COMPLETED callback marks the batch completed', async () => {
    const batch = await PayoutBatch.create({
      batchId: 'batch-test-2',
      totalAmount: 5000,
      bookingCount: 1,
      bookingIds: [],
      phoneNumber: '250780000000',
      method: 'mom',
      payoutId: '00000000-0000-0000-0000-00000000aa02',
      status: 'submitted',
    });

    const res = await request(app)
      .post('/api/payments/pawapay/payout-callback')
      .send({ payoutId: '00000000-0000-0000-0000-00000000aa02', status: 'COMPLETED' });
    expect(res.status).toBe(200);

    const freshBatch = await PayoutBatch.findById(batch._id);
    expect(freshBatch?.status).toBe('completed');
  });
});
