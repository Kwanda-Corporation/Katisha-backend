process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.GOOGLE_CLIENT_ID = '';
process.env.NODE_ENV = 'test';
process.env.PAYMENT_ENV = 'sandbox';

import mongoose, { Types } from 'mongoose';
import bcrypt from 'bcryptjs';
import User from '../models/User';
import Booking from '../models/Booking';
import Referral from '../models/Referral';
import PromoterCommission from '../models/PromoterCommission';
import SystemSetting from '../models/SystemSetting';
import {
  attributePromoter,
  captureCommission,
  reverseCommission,
  getPromoterEarnings,
} from '../services/CommissionService';
import { authorize } from '../middlewares/auth';
import { effectiveRoles } from '../utils/authUser';

/**
 * Always a local, disposable database. Importing any model pulls in
 * `config/env`, which loads `.env.development` and points MONGODB_URI at Atlas,
 * so the URI must be derived explicitly rather than inherited.
 */
const MONGO_URI =
  process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/vuduka_promotertest';

let seq = 0;
const nextPhone = () => `25078${String(8000000 + seq++).slice(0, 7)}`;

async function makeUser(overrides: Record<string, any> = {}) {
  const phone = nextPhone();
  return User.create({
    username: phone,
    password: await bcrypt.hash('secret1234', 4),
    name: overrides.name || 'Test User',
    phone,
    role: 'user',
    ...overrides,
  });
}

async function makePromoter(opts: { code?: string; status?: string } = {}) {
  const user = await makeUser({
    roles: ['user', 'promoter'],
    role: 'user',
    promoterCode: opts.code || 'KT-TEST01',
    promoterStatus: opts.status || 'active',
  });
  return user;
}

let refSeq = 0;

/** Minimal paid booking with a net system fee, so commission is commissionable. */
async function makePaidBooking(attrs: Record<string, any> = {}) {
  return Booking.create({
    agency: new Types.ObjectId(),
    route: new Types.ObjectId(),
    journeyType: 'east_africa',
    origin: 'Kigali',
    destination: 'Musanze',
    travelDate: new Date(Date.now() + 86400000),
    travelTime: '07:00',
    seats: 1,
    seatNumbers: ['A1'],
    referenceCode: `REF-${++refSeq}`,
    totalAmount: 20000,
    systemFee: 2000,
    agencyAmount: 18000,
    netSystemFee: 1400,
    payoutAmount: 18000,
    payoutStatus: 'pending',
    status: 'confirmed',
    paymentStatus: 'paid',
    paymentMethod: 'mom',
    paymentChannel: 'pawapay_online',
    isGuest: false,
    freeTicketUsed: false,
    isBulkBooking: false,
    ...attrs,
  });
}

beforeAll(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 20000 });
  // Building the model indexes is what makes the unique `booking` index (and
  // therefore the idempotency guarantee) real in this test database.
  await Promise.all(
    [User, Booking, Referral, PromoterCommission, SystemSetting].map((m) => m.syncIndexes())
  );
  // `isPromoterProgramEnabled` reads these, so seed them explicitly.
  await SystemSetting.create({ key: 'promoter_enabled', value: true });
  await SystemSetting.create({ key: 'promoter_commission_rate', value: 10 });
}, 60000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}, 10000);

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Booking.deleteMany({}),
    Referral.deleteMany({}),
    PromoterCommission.deleteMany({}),
  ]);
});

/** Minimal express Response double: `status()` must be chainable. */
function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = jest.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((body: any) => {
    res.body = body;
    return res;
  });
  return res;
}

describe('multi-role support', () => {
  it('keeps the legacy role and mirrors it into roles on create', async () => {
    const user = await makeUser({ role: 'user' });
    expect(user.roles).toContain('user');
  });

  it('adds the primary role to roles when a custom array omits it', async () => {
    const user = await makeUser({ role: 'agency_admin', roles: ['user'] });
    expect(user.roles).toEqual(expect.arrayContaining(['user', 'agency_admin']));
  });

  it('always grants a promoter the base user role', async () => {
    const user = await makeUser({ role: 'user', roles: ['promoter'] });
    expect(user.roles).toEqual(expect.arrayContaining(['promoter', 'user']));
  });

  it('falls back to [role] for documents written before the backfill', () => {
    expect(effectiveRoles({ role: 'promoter' })).toEqual(['promoter']);
    expect(effectiveRoles({ role: 'user', roles: [] })).toEqual(['user']);
    expect(effectiveRoles({ role: 'user', roles: ['user', 'promoter'] })).toEqual([
      'user',
      'promoter',
    ]);
  });

  it('authorizes a promoter whose primary role is still "user"', () => {
    const next = jest.fn();
    const res = mockRes();
    const guard = authorize('promoter');
    guard({ user: { userId: 'x', role: 'user', roles: ['user', 'promoter'] } } as any, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('still rejects a user who does not hold the role', () => {
    const next = jest.fn();
    const res = mockRes();
    const guard = authorize('promoter');
    guard({ user: { userId: 'x', role: 'user', roles: ['user'] } } as any, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('never leaks the password or payout phone through toJSON', async () => {
    const json = await makeUser({ promoterPayoutPhone: '250788000000' });
    const out = json.toJSON();
    expect(out.password).toBeUndefined();
    expect(out.promoterPayoutPhone).toBeUndefined();
  });
});

describe('attributePromoter', () => {
  it('attributes a customer to an active promoter', async () => {
    const promoter = await makePromoter();
    const customer = await makeUser();

    const result = await attributePromoter({
      customerId: customer._id as any,
      rawCode: 'kt-test01',
    });

    expect(result.promoter?.toString()).toBe(promoter._id.toString());
    expect(await Referral.countDocuments({})).toBe(1);
  });

  it('blocks self-referral', async () => {
    const promoter = await makePromoter();
    const result = await attributePromoter({
      customerId: promoter._id as any,
      rawCode: promoter.promoterCode,
    });

    expect(result.rejectedReason).toBe('self_referral');
    expect(await Referral.countDocuments({})).toBe(0);
  });

  it('rejects an unknown code', async () => {
    const customer = await makeUser();
    const result = await attributePromoter({ customerId: customer._id as any, rawCode: 'NOPE00' });
    expect(result.rejectedReason).toBe('unknown_code');
  });

  it('rejects a suspended promoter', async () => {
    await makePromoter({ status: 'suspended' });
    const customer = await makeUser();
    const result = await attributePromoter({
      customerId: customer._id as any,
      rawCode: 'KT-TEST01',
    });
    expect(result.rejectedReason).toBe('promoter_inactive');
  });

  it('matches a code the customer retyped without its hyphen or case', async () => {
    const promoter = await makePromoter({ code: 'KT-ABC123' });
    const customer = await makeUser();

    const result = await attributePromoter({
      customerId: customer._id as any,
      rawCode: 'kt abc123',
    });

    expect(result.promoter?.toString()).toBe(promoter._id.toString());
  });

  it('keeps a customer bound to their first promoter', async () => {
    const first = await makePromoter({ code: 'KT-FIRST1' });
    await makePromoter({ code: 'KT-SECOND' });
    const customer = await makeUser();

    await attributePromoter({ customerId: customer._id as any, rawCode: 'KT-FIRST1' });
    const second = await attributePromoter({
      customerId: customer._id as any,
      rawCode: 'KT-SECOND',
    });

    expect(second.rejectedReason).toBe('already_referred');
    expect(await Referral.countDocuments({ promoter: first._id })).toBe(1);
  });
});

describe('captureCommission', () => {
  it('earns a percentage of the net system fee', async () => {
    const promoter = await makePromoter();
    const customer = await makeUser();
    const attribution = await attributePromoter({
      customerId: customer._id as any,
      rawCode: promoter.promoterCode,
    });
    const booking = await makePaidBooking({
      user: customer._id,
      promoter: attribution.promoter,
      referral: attribution.referral,
      netSystemFee: 1400,
    });

    const result = await captureCommission({ bookingId: booking._id });

    expect(result.created).toBe(true);
    // 10% of 1400
    expect(result.commission.amount).toBe(140);
    expect(result.commission.status).toBe('earned');
  });

  it('is idempotent for the same booking', async () => {
    const promoter = await makePromoter();
    const customer = await makeUser();
    const booking = await makePaidBooking({ user: customer._id, promoter: promoter._id });

    await captureCommission({ bookingId: booking._id });
    const second = await captureCommission({ bookingId: booking._id });

    expect(second.created).toBe(false);
    expect(await PromoterCommission.countDocuments({ booking: booking._id })).toBe(1);
  });

  it('does nothing for an unpaid booking', async () => {
    const promoter = await makePromoter();
    const booking = await makePaidBooking({
      promoter: promoter._id,
      paymentStatus: 'processing',
    });

    const result = await captureCommission({ bookingId: booking._id });
    expect(result.reason).toBe('booking_not_paid');
  });

  it('does nothing for a free-ticket booking', async () => {
    const promoter = await makePromoter();
    const booking = await makePaidBooking({
      promoter: promoter._id,
      freeTicketUsed: true,
      payoutAmount: 0,
    });

    const result = await captureCommission({ bookingId: booking._id });
    expect(result.reason).toBe('no_paid_value');
  });

  it('does nothing without promoter attribution', async () => {
    const booking = await makePaidBooking({});
    const result = await captureCommission({ bookingId: booking._id });
    expect(result.reason).toBe('no_promoter_attribution');
  });

  it('marks the referral converted and accumulates lifetime value', async () => {
    const promoter = await makePromoter();
    const customer = await makeUser();
    const attribution = await attributePromoter({
      customerId: customer._id as any,
      rawCode: promoter.promoterCode,
    });
    const booking = await makePaidBooking({
      user: customer._id,
      promoter: attribution.promoter,
      referral: attribution.referral,
    });

    await captureCommission({ bookingId: booking._id });
    const referral = await Referral.findById(attribution.referral);

    expect(referral?.status).toBe('converted');
    expect(referral?.lifetimeValue).toBe(140);
  });
});

describe('reverseCommission', () => {
  it('reverses an earned commission and is idempotent', async () => {
    const promoter = await makePromoter();
    const customer = await makeUser();
    const booking = await makePaidBooking({ promoter: promoter._id, user: customer._id });
    await captureCommission({ bookingId: booking._id });

    const first = await reverseCommission({ bookingId: booking._id, reason: 'refunded' });
    const second = await reverseCommission({ bookingId: booking._id });

    expect(first.commission.status).toBe('reversed');
    expect(second.reason).toBe('already_reversed');
    expect(await PromoterCommission.countDocuments({ status: 'reversed' })).toBe(1);
  });

  it('is a no-op when there is no commission', async () => {
    const booking = await makePaidBooking({});
    const result = await reverseCommission({ bookingId: booking._id });
    expect(result.reason).toBe('no_commission');
  });
});

describe('getPromoterEarnings', () => {
  it('separates available, paid and reversed totals', async () => {
    const promoter = await makePromoter();
    const customer = await makeUser();

    const available = await makePaidBooking({ promoter: promoter._id, user: customer._id });
    await captureCommission({ bookingId: available._id });

    const reversedBooking = await makePaidBooking({
      promoter: promoter._id,
      user: customer._id,
    });
    await captureCommission({ bookingId: reversedBooking._id });
    await reverseCommission({ bookingId: reversedBooking._id });

    const summary = await getPromoterEarnings(promoter._id);

    expect(summary.availableBalance).toBe(140);
    expect(summary.reversedTotal).toBe(140);
    expect(summary.paidTotal).toBe(0);
    expect(summary.lifetimeEarned).toBe(140);
  });
});
