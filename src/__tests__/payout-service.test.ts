process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_REFRESH_SECRET = 'x';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.NODE_ENV = 'test';
process.env.PAYMENT_ENV = 'sandbox';
// The PIN under test. Deliberately NOT the real one.
process.env.PAYOUT_PIN = '20071982';

import mongoose, { Types } from 'mongoose';
import Booking from '../models/Booking';
// Registered so the `agency` populate in listPayableBookings resolves. The app
// gets this for free from models/index.ts on boot; a unit test importing only
// Booking would hit MissingSchemaError.
import '../models/Agency';
import PayoutBatch from '../models/PayoutBatch';
import AuditLog from '../models/AuditLog';
import { env } from '../config/env';
import { paymentService } from '../services/PaymentService';
import {
  createManualPayout,
  listPayableBookings,
  normalizePayoutPhone,
  verifyPayoutPin,
  isPayoutConfigured,
} from '../services/PayoutService';

/**
 * Always a local, disposable database. Importing any model pulls in
 * `config/env`, which loads `.env.development` and points MONGODB_URI at Atlas.
 */
const MONGO_URI =
  process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/vuduka_payouttest';

let seq = 0;

const ADMIN = new Types.ObjectId();

async function makeBooking(overrides: Record<string, any> = {}) {
  return Booking.create({
    agency: new Types.ObjectId(),
    route: new Types.ObjectId(),
    journeyType: 'east_africa',
    origin: 'Kigali',
    destination: 'Musanze',
    travelDate: new Date('2026-12-01T08:00:00Z'),
    travelTime: '08:00',
    seats: 1,
    passengerDetails: [{ name: 'Test Passenger', phone: '+250788123456' }],
    totalAmount: 5000,
    payoutAmount: 5000,
    status: 'confirmed',
    paymentStatus: 'paid',
    payoutStatus: 'pending_disbursement',
    referenceCode: `BOK-PAY-${String(++seq).padStart(4, '0')}`,
    ...overrides,
  });
}

beforeAll(async () => {
  await mongoose.connect(MONGO_URI);
});

afterAll(async () => {
  await mongoose.disconnect();
});

beforeEach(async () => {
  await Promise.all([
    Booking.deleteMany({}),
    PayoutBatch.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  jest.restoreAllMocks();
  // Default: a healthy wallet, provider accepts. Individual tests override.
  jest.spyOn(paymentService, 'getWalletBalance').mockResolvedValue(1_000_000);
  jest.spyOn(paymentService, 'initiateBatchPayout').mockResolvedValue({ payoutId: 'payout-abc-123' });
});

describe('payout PIN', () => {
  it('accepts the configured PIN and rejects anything else', () => {
    expect(isPayoutConfigured()).toBe(true);
    expect(verifyPayoutPin('20071982')).toBe(true);
    expect(verifyPayoutPin('20071983')).toBe(false);
    expect(verifyPayoutPin('00000000')).toBe(false);
  });

  it('rejects wrong types and near-misses without throwing', () => {
    expect(verifyPayoutPin(undefined)).toBe(false);
    expect(verifyPayoutPin(null)).toBe(false);
    expect(verifyPayoutPin(20071982)).toBe(false);
    expect(verifyPayoutPin({})).toBe(false);
    expect(verifyPayoutPin('2007198')).toBe(false); // shorter
    expect(verifyPayoutPin('200719822')).toBe(false); // longer
    expect(verifyPayoutPin(' 20071982')).toBe(false); // whitespace is not stripped
  });

  it('fails closed when no PIN is configured', () => {
    const original = env.payoutPin;
    env.payoutPin = '';
    // An unconfigured deployment must refuse every PIN, including the right one,
    // rather than falling back to something guessable.
    expect(isPayoutConfigured()).toBe(false);
    expect(verifyPayoutPin('')).toBe(false);
    expect(verifyPayoutPin('20071982')).toBe(false);
    env.payoutPin = original;
    expect(isPayoutConfigured()).toBe(true);
  });
});

describe('normalizePayoutPhone', () => {
  it('strips formatting and accepts valid MSISDNs', () => {
    expect(normalizePayoutPhone(' 250783456789 ')).toBe('250783456789');
    expect(normalizePayoutPhone('250 783 456 789')).toBe('250783456789');
    expect(normalizePayoutPhone('+250-783-456-789')).toBe('+250783456789');
    expect(normalizePayoutPhone('(250) 783456789')).toBe('250783456789');
  });

  it('rejects junk', () => {
    expect(normalizePayoutPhone('')).toBeNull();
    expect(normalizePayoutPhone('abc')).toBeNull();
    expect(normalizePayoutPhone('12345')).toBeNull();
    expect(normalizePayoutPhone(250783456789)).toBeNull();
    expect(normalizePayoutPhone(undefined)).toBeNull();
    expect(normalizePayoutPhone("'; DROP TABLE bookings; --")).toBeNull();
  });
});

describe('listPayableBookings', () => {
  it('returns only paid, confirmed bookings awaiting disbursement', async () => {
    await makeBooking({ referenceCode: 'OK-1' });
    await makeBooking({ referenceCode: 'OK-2' });
    await makeBooking({ referenceCode: 'DISBURSED', payoutStatus: 'disbursed' });
    await makeBooking({ referenceCode: 'UNPAID', paymentStatus: 'processing' });
    await makeBooking({ referenceCode: 'PENDING', status: 'pending' });
    await makeBooking({ referenceCode: 'CANCELLED', status: 'cancelled' });

    const list = await listPayableBookings();
    const codes = list.map((b: any) => b.referenceCode).sort();
    expect(codes).toEqual(['OK-1', 'OK-2']);
  });

  it('includes issued bookings (trip already departed)', async () => {
    await makeBooking({ referenceCode: 'ISSUED', status: 'issued' });
    const list = await listPayableBookings();
    expect(list.map((b: any) => b.referenceCode)).toEqual(['ISSUED']);
  });
});

describe('createManualPayout', () => {
  it('pays only the selected bookings and marks exactly those disbursed', async () => {
    const a = await makeBooking({ payoutAmount: 5000 });
    const b = await makeBooking({ payoutAmount: 7000 });
    const leftBehind = await makeBooking({ payoutAmount: 9000 });

    const result = await createManualPayout({
      bookingIds: [String(a._id), String(b._id)],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
      requestedByLabel: 'admin@katisha.today',
    });

    expect(result.ran).toBe(true);
    expect(result.bookingCount).toBe(2);
    expect(result.totalAmount).toBe(12000);

    // The unticked booking must still be waiting.
    expect((await Booking.findById(leftBehind._id))?.payoutStatus).toBe('pending_disbursement');

    const paid = await Booking.findById(a._id);
    expect(paid?.payoutStatus).toBe('disbursed');
    expect(paid?.payoutBatchId).toBe(result.batchId);
    expect(paid?.disbursedAt).toBeInstanceOf(Date);

    const record = await PayoutBatch.findOne({ batchId: result.batchId });
    expect(record?.status).toBe('submitted');
    expect(record?.payoutId).toBe('payout-abc-123');
    expect(record?.phoneNumber).toBe('250783456789');
    expect(record?.requestedBy?.toString()).toBe(ADMIN.toString());
    expect(record?.requestedByLabel).toBe('admin@katisha.today');
    expect(record?.bookingIds).toHaveLength(2);

    const audit = await AuditLog.findOne({ action: 'payout.executed' });
    expect(audit?.after?.totalAmount).toBe(12000);
    expect(audit?.after?.phoneNumber).toBe('250783456789');
  });

  it('sends the selected amount to the phone the admin typed, not a stored one', async () => {
    const a = await makeBooking({ payoutAmount: 5000 });
    await createManualPayout({
      bookingIds: [String(a._id)],
      phoneNumber: '250788111222',
      requestedBy: ADMIN,
    });
    expect(paymentService.initiateBatchPayout).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5000, phoneNumber: '250788111222' })
    );
  });

  it('deduplicates repeated booking ids so an amount cannot be double-counted', async () => {
    const a = await makeBooking({ payoutAmount: 5000 });
    const result = await createManualPayout({
      bookingIds: [String(a._id), String(a._id), String(a._id)],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });
    expect(result.ran).toBe(true);
    expect(result.bookingCount).toBe(1);
    expect(result.totalAmount).toBe(5000);
  });

  it('refuses the whole payout if any selected booking is not payable', async () => {
    const good = await makeBooking({ payoutAmount: 5000 });
    const alreadyPaid = await makeBooking({ payoutStatus: 'disbursed' });

    const result = await createManualPayout({
      bookingIds: [String(good._id), String(alreadyPaid._id)],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });

    expect(result.ran).toBe(false);
    expect(result.rejectedBookingIds).toEqual([String(alreadyPaid._id)]);
    // Nothing dispatched, and the good booking is untouched.
    expect(paymentService.initiateBatchPayout).not.toHaveBeenCalled();
    expect((await Booking.findById(good._id))?.payoutStatus).toBe('pending_disbursement');
    expect(await PayoutBatch.countDocuments()).toBe(0);
  });

  it('ignores booking ids that do not exist rather than paying a phantom', async () => {
    const a = await makeBooking({ payoutAmount: 5000 });
    const result = await createManualPayout({
      bookingIds: [String(a._id), String(new Types.ObjectId())],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });
    expect(result.ran).toBe(false);
    expect(paymentService.initiateBatchPayout).not.toHaveBeenCalled();
  });

  it('requires at least one booking', async () => {
    const result = await createManualPayout({
      bookingIds: [],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });
    expect(result.ran).toBe(false);
    expect(result.reason).toMatch(/at least one/i);
  });

  it('requires a valid phone number', async () => {
    const a = await makeBooking();
    for (const phone of ['', 'not-a-phone', '123', undefined]) {
      const result = await createManualPayout({
        bookingIds: [String(a._id)],
        phoneNumber: phone as any,
        requestedBy: ADMIN,
      });
      expect(result.ran).toBe(false);
      expect(result.reason).toMatch(/phone/i);
    }
    expect(paymentService.initiateBatchPayout).not.toHaveBeenCalled();
  });

  it('records a skipped batch and sends nothing when the wallet is short', async () => {
    jest.spyOn(paymentService, 'getWalletBalance').mockResolvedValue(1000);
    const a = await makeBooking({ payoutAmount: 50000 });

    const result = await createManualPayout({
      bookingIds: [String(a._id)],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });

    expect(result.ran).toBe(false);
    expect(result.reason).toMatch(/Insufficient balance/);
    expect(paymentService.initiateBatchPayout).not.toHaveBeenCalled();
    expect((await Booking.findById(a._id))?.payoutStatus).toBe('pending_disbursement');

    const skipped = await PayoutBatch.findOne({ batchId: result.batchId });
    expect(skipped?.status).toBe('skipped');
    expect(skipped?.error).toMatch(/Insufficient balance/);
  });

  it('leaves bookings payable and audits the failure when pawaPay rejects', async () => {
    jest.spyOn(paymentService, 'initiateBatchPayout').mockRejectedValue(
      new Error('Payout rejected by pawaPay (INVALID_RECIPIENT)')
    );
    const a = await makeBooking({ payoutAmount: 5000 });

    const result = await createManualPayout({
      bookingIds: [String(a._id)],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });

    expect(result.ran).toBe(false);
    expect(result.reason).toMatch(/INVALID_RECIPIENT/);
    // Money never left, so the booking must be payable again.
    expect((await Booking.findById(a._id))?.payoutStatus).toBe('pending_disbursement');
    expect((await PayoutBatch.findOne({ batchId: result.batchId }))?.status).toBe('failed');
    expect(await AuditLog.findOne({ action: 'payout.failed' })).toBeTruthy();
  });

  it('proceeds when the wallet balance is unknown rather than blocking payouts', async () => {
    jest.spyOn(paymentService, 'getWalletBalance').mockResolvedValue(null);
    const a = await makeBooking({ payoutAmount: 5000 });
    const result = await createManualPayout({
      bookingIds: [String(a._id)],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });
    expect(result.ran).toBe(true);
    expect(result.balanceBefore).toBeNull();
  });

  it('rejects malformed booking ids before touching the database', async () => {
    const result = await createManualPayout({
      bookingIds: ['not-an-object-id'],
      phoneNumber: '250783456789',
      requestedBy: ADMIN,
    });
    expect(result.ran).toBe(false);
    expect(result.reason).toMatch(/invalid/i);
  });
});
