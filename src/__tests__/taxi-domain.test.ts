process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.GOOGLE_CLIENT_ID = '';
process.env.NODE_ENV = 'test';
process.env.PAYMENT_ENV = 'sandbox';

import mongoose, { Types } from 'mongoose';
import User from '../models/User';
import TaxiTrip from '../models/TaxiTrip';
import TaxiBooking from '../models/TaxiBooking';
import Payment from '../models/Payment';
import Refund from '../models/Refund';
import SystemSetting from '../models/SystemSetting';
import {
  allowedBookingSourceStatuses,
  canActorTransitionBooking,
  canTransitionBookingStatus,
  canTransitionDriverApproval,
  canTransitionPaymentStatus,
  driverBookingActions,
  wasPaymentReceived,
} from '../utils/taxiStatus';
import { quoteTaxiFare } from '../utils/taxiFare';
import { computeTransactionFee, decideTaxiRefund } from '../utils/taxiRefundPolicy';
import {
  getTaxiSettings,
  TAXI_SETTING_DEFAULTS,
  TAXI_SETTING_KEYS,
} from '../services/TaxiSettingsService';
import {
  holdSeats,
  releaseBookingSeats,
  releaseSeats,
  transitionBooking,
  transitionBookingAndReleaseSeats,
  transitionPayment,
} from '../services/TaxiSeatService';

/**
 * Always a local, disposable database: importing any model pulls in
 * `config/env`, which loads `.env.development` and its Atlas URI, so the test
 * URI is derived explicitly rather than inherited.
 */
const MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/katisha_taxi_test';

const KIGALI: [number, number] = [30.0619, -1.9441];
const KAMONYI: [number, number] = [29.9, -2.05];
const HUYE: [number, number] = [29.7394, -2.5967];
const point = (coordinates: [number, number]) => ({ type: 'Point' as const, coordinates });

let seq = 0;
async function makeUser(role: string = 'user', roles: string[] = [role]) {
  seq += 1;
  return User.create({
    username: `taxi_user_${seq}`,
    password: 'not-used-in-this-test',
    name: `Taxi User ${seq}`,
    phone: `+25078${String(10000000 + seq)}`,
    role,
    roles,
  });
}

async function makeTrip(overrides: Record<string, any> = {}) {
  const { __driver, route: routeOverrides, ...tripFields } = overrides;
  const driver = __driver ?? (await makeUser('driver', ['user', 'driver']));
  const route = {
    originName: 'Kigali',
    destinationName: 'Huye',
    origin: point(KIGALI),
    destination: point(HUYE),
    stops: [],
    geometry: { type: 'LineString', coordinates: [KIGALI, KAMONYI, HUYE] },
    distanceMeters: 135000,
    durationSeconds: 9000,
    ...(routeOverrides ?? {}),
  };
  return TaxiTrip.create({
    driver: driver._id,
    vehicle: new Types.ObjectId(),
    ownerType: 'driver',
    owner: driver._id,
    departureAt: new Date(Date.now() + 3_600_000),
    tripType: 'shared',
    seatsTotal: 4,
    seatsAvailable: 4,
    pricePerSeat: 5000,
    status: 'scheduled',
    acceptingRequests: true,
    ...tripFields,
    route,
  });
}

let bookingSeq = 0;
function bookingPayload(trip: any, passenger: any, overrides: Record<string, any> = {}) {
  bookingSeq += 1;
  const at = new Date();
  return {
    referenceCode: `TX-TEST-${bookingSeq}`,
    passenger: passenger._id,
    trip: trip._id,
    driver: trip.driver,
    vehicle: trip.vehicle,
    ownerType: trip.ownerType,
    owner: trip.owner,
    tripType: trip.tripType,
    pickup: { name: 'Kamonyi', point: point(KAMONYI) },
    destination: { name: 'Huye', point: point(HUYE) },
    passengers: 1,
    respondBy: new Date(Date.now() + 3_600_000),
    status: 'pending',
    statusHistory: [{ status: 'pending', at, by: passenger._id, byRole: 'passenger' }],
    paymentStatus: 'pending',
    paymentHistory: [{ status: 'pending', at, by: passenger._id, byRole: 'passenger' }],
    fare: {
      unitPrice: 5000,
      passengers: 1,
      rideFare: 5000,
      total: 5000,
      currency: 'RWF',
      commissionRatePct: 10,
      commission: 500,
      driverNet: 4500,
    },
    ...overrides,
  };
}

async function makeBooking(trip: any, passenger: any, overrides: Record<string, any> = {}) {
  const booking = await TaxiBooking.create(bookingPayload(trip, passenger, overrides));
  // A pending booking always holds its seats on the trip.
  if (booking.status === 'pending') {
    await holdSeats(trip._id, booking.passengers);
  }
  return booking;
}

beforeAll(async () => {
  await mongoose.connect(MONGO_URI);
});

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    TaxiTrip.deleteMany({}),
    TaxiBooking.deleteMany({}),
    Payment.deleteMany({}),
    Refund.deleteMany({}),
    SystemSetting.deleteMany({}),
  ]);
});

/* ========================================================================== */
/*                         Pure domain rules (no DB)                          */
/* ========================================================================== */

describe('Taxi status machines', () => {
  it('allows only legal booking moves', () => {
    expect(canTransitionBookingStatus('pending', 'confirmed')).toBe(true);
    expect(canTransitionBookingStatus('pending', 'completed')).toBe(false);
    expect(canTransitionBookingStatus('confirmed', 'in_progress')).toBe(false);
    expect(canTransitionBookingStatus('in_progress', 'completed')).toBe(true);
    for (const terminal of ['completed', 'rejected', 'expired', 'cancelled', 'no_show'] as const) {
      expect(canTransitionBookingStatus(terminal, 'confirmed')).toBe(false);
      expect(canTransitionBookingStatus(terminal, 'cancelled')).toBe(false);
    }
  });

  it('enforces which actor may make each booking move', () => {
    // Only the driver accepts a pending request — the passenger cannot confirm themselves.
    expect(canActorTransitionBooking('driver', 'pending', 'confirmed')).toBe(true);
    expect(canActorTransitionBooking('passenger', 'pending', 'confirmed')).toBe(false);
    expect(canActorTransitionBooking('admin', 'pending', 'confirmed')).toBe(false);
    // Expiry is a platform action.
    expect(canActorTransitionBooking('system', 'pending', 'expired')).toBe(true);
    expect(canActorTransitionBooking('driver', 'pending', 'expired')).toBe(false);
    // Passenger may cancel while pending / confirmed / arrived, not mid-ride.
    expect(canActorTransitionBooking('passenger', 'pending', 'cancelled')).toBe(true);
    expect(canActorTransitionBooking('passenger', 'confirmed', 'cancelled')).toBe(true);
    expect(canActorTransitionBooking('passenger', 'in_progress', 'cancelled')).toBe(false);
    // Driver cannot skip trip steps.
    expect(canActorTransitionBooking('driver', 'confirmed', 'completed')).toBe(false);
    expect(canActorTransitionBooking('driver', 'confirmed', 'driver_arrived')).toBe(true);
    expect(allowedBookingSourceStatuses('confirmed', 'driver')).toEqual(['pending']);
    expect(driverBookingActions('confirmed')).toEqual(
      expect.arrayContaining(['driver_arrived', 'cancelled', 'no_show']),
    );
  });

  it('never lets a failed payment become paid', () => {
    expect(canTransitionPaymentStatus('failed', 'paid')).toBe(false);
    expect(canTransitionPaymentStatus('processing', 'paid')).toBe(true);
    expect(canTransitionPaymentStatus('pending', 'paid')).toBe(true);
    expect(canTransitionPaymentStatus('paid', 'refund_pending')).toBe(true);
    expect(canTransitionPaymentStatus('refund_pending', 'refunded')).toBe(true);
    expect(canTransitionPaymentStatus('refunded', 'paid')).toBe(false);
    expect(canTransitionPaymentStatus('refund_failed', 'refund_pending')).toBe(true);
    expect(wasPaymentReceived('failed')).toBe(false);
    expect(wasPaymentReceived('pending')).toBe(false);
    expect(wasPaymentReceived('paid')).toBe(true);
    expect(wasPaymentReceived('refund_pending')).toBe(true);
  });

  it('guards driver and vehicle approval moves', () => {
    expect(canTransitionDriverApproval('pending', 'approved')).toBe(true);
    expect(canTransitionDriverApproval('pending', 'suspended')).toBe(false);
    expect(canTransitionDriverApproval('approved', 'suspended')).toBe(true);
    expect(canTransitionDriverApproval('rejected', 'pending')).toBe(true);
    expect(canTransitionDriverApproval('suspended', 'pending')).toBe(false);
  });
});

describe('Taxi fare engine', () => {
  it('charges per seat for shared rides and takes commission from the fare', () => {
    const fare = quoteTaxiFare({ tripType: 'shared', unitPrice: 1500, passengers: 2 });
    expect(fare).toMatchObject({
      rideFare: 3000,
      total: 3000,
      commissionRatePct: 10,
      commission: 300,
      driverNet: 2700,
      currency: 'RWF',
    });
  });

  it('charges the whole-vehicle price for private rides', () => {
    const fare = quoteTaxiFare({
      tripType: 'private',
      unitPrice: 5000,
      privatePrice: 20000,
      passengers: 3,
      commissionRatePct: 12.5,
    });
    expect(fare.total).toBe(20000);
    expect(fare.commission).toBe(2500);
    expect(fare.driverNet).toBe(17500);
  });

  it('rejects missing prices or passenger counts', () => {
    expect(() => quoteTaxiFare({ tripType: 'shared', unitPrice: 0, passengers: 1 })).toThrow();
    expect(() => quoteTaxiFare({ tripType: 'shared', unitPrice: 1000, passengers: 0 })).toThrow();
    expect(() =>
      quoteTaxiFare({ tripType: 'private', unitPrice: 1000, passengers: 1 }),
    ).toThrow(/private/);
  });
});

describe('Taxi refund policy', () => {
  // 10,000 RWF paid, 2% provider fee => fee 200, refundable pool 9,800.
  const paid = 10_000;
  const feeRate = 0.02;

  it('never refunds the provider transaction fee', () => {
    expect(computeTransactionFee(paid, feeRate)).toBe(200);
    const decision = decideTaxiRefund({
      trigger: 'driver_rejected',
      paymentStatus: 'paid',
      paidAmount: paid,
      depositFeeRate: feeRate,
    });
    expect(decision).toMatchObject({
      eligible: true,
      amount: 9800,
      transactionFee: 200,
      nonRefundableFare: 0,
      rule: 'driver_rejected_full_refund_minus_fee',
    });
  });

  it('refunds in full (minus fee) on timeout, driver cancellation and breakdown before pickup', () => {
    for (const trigger of [
      'request_timeout',
      'driver_cancelled',
      'vehicle_breakdown_before_pickup',
    ] as const) {
      const d = decideTaxiRefund({
        trigger,
        paymentStatus: 'paid',
        paidAmount: paid,
        depositFeeRate: feeRate,
      });
      expect(d.eligible).toBe(true);
      expect(d.amount).toBe(9800);
      expect(d.transactionFee).toBe(200);
    }
  });

  it('allows free passenger cancellation while pending', () => {
    const d = decideTaxiRefund({
      trigger: 'passenger_cancelled',
      paymentStatus: 'paid',
      paidAmount: paid,
      depositFeeRate: feeRate,
      bookingStatus: 'pending',
    });
    expect(d.eligible).toBe(true);
    expect(d.amount).toBe(9800);
  });

  it('refuses a refund once a live-trip driver is already confirmed', () => {
    const d = decideTaxiRefund({
      trigger: 'passenger_cancelled',
      paymentStatus: 'paid',
      paidAmount: paid,
      depositFeeRate: feeRate,
      bookingStatus: 'confirmed',
      scheduledPickupAt: null,
    });
    expect(d.eligible).toBe(false);
    expect(d.amount).toBe(0);
    expect(d.nonRefundableFare).toBe(9800);
  });

  it('honours the free cancellation window for scheduled trips', () => {
    const now = new Date('2026-12-26T10:00:00Z');
    const early = decideTaxiRefund({
      trigger: 'passenger_cancelled',
      paymentStatus: 'paid',
      paidAmount: paid,
      depositFeeRate: feeRate,
      bookingStatus: 'confirmed',
      scheduledPickupAt: new Date('2026-12-26T13:00:00Z'), // 3 hours before pickup
      now,
      freeCancelBeforeMin: 60,
    });
    expect(early.eligible).toBe(true);
    expect(early.amount).toBe(9800);

    const late = decideTaxiRefund({
      trigger: 'passenger_cancelled',
      paymentStatus: 'paid',
      paidAmount: paid,
      depositFeeRate: feeRate,
      bookingStatus: 'confirmed',
      scheduledPickupAt: new Date('2026-12-26T10:30:00Z'), // only 30 minutes before pickup
      now,
      freeCancelBeforeMin: 60,
    });
    expect(late.eligible).toBe(false);
    expect(late.amount).toBe(0);
  });

  it('keeps the fare on a no-show', () => {
    const d = decideTaxiRefund({
      trigger: 'passenger_no_show',
      paymentStatus: 'paid',
      paidAmount: paid,
      depositFeeRate: feeRate,
    });
    expect(d.eligible).toBe(false);
    expect(d.amount).toBe(0);
    expect(d.nonRefundableFare).toBe(9800);
  });

  it('refunds the uncompleted share on a breakdown after pickup, minus the fee', () => {
    const d = decideTaxiRefund({
      trigger: 'vehicle_breakdown_after_pickup',
      paymentStatus: 'paid',
      paidAmount: paid,
      depositFeeRate: feeRate,
      completedDistanceFraction: 0.4,
    });
    expect(d.eligible).toBe(true);
    expect(d.amount).toBe(5880); // 9800 * 60%
    expect(d.transactionFee).toBe(200);
    expect(d.nonRefundableFare).toBe(3920);
    // The three parts always add back up to what the passenger paid.
    expect(d.amount + d.transactionFee + d.nonRefundableFare).toBe(paid);
  });

  it('never refunds a payment that was never received', () => {
    for (const status of ['pending', 'processing', 'failed']) {
      const d = decideTaxiRefund({
        trigger: 'driver_rejected',
        paymentStatus: status,
        paidAmount: paid,
        depositFeeRate: feeRate,
      });
      expect(d.eligible).toBe(false);
      expect(d.amount).toBe(0);
      expect(d.rule).toBe('payment_not_received');
    }
  });

  it('is not eligible when nothing remains after the transaction fee', () => {
    const d = decideTaxiRefund({
      trigger: 'driver_rejected',
      paymentStatus: 'paid',
      paidAmount: 100,
      transactionFee: 100,
    });
    expect(d.eligible).toBe(false);
    expect(d.amount).toBe(0);
    expect(d.transactionFee).toBe(100);
  });
});

/* ========================================================================== */
/*                        Database-backed behaviour                           */
/* ========================================================================== */

describe('Taxi settings (configurable, validated)', () => {
  it('falls back to the agreed defaults when no rows exist', async () => {
    expect(await getTaxiSettings()).toEqual(TAXI_SETTING_DEFAULTS);
    expect(TAXI_SETTING_DEFAULTS).toMatchObject({
      maxDetourKm: 2,
      acceptWindowLiveSec: 600,
      acceptWindowScheduledSec: 600,
      locationStaleSec: 60,
      commissionRatePct: 10,
    });
  });

  it('applies stored overrides and ignores invalid values', async () => {
    await SystemSetting.create([
      { key: TAXI_SETTING_KEYS.MAX_DETOUR_KM, value: 3.5 },
      { key: TAXI_SETTING_KEYS.COMMISSION_RATE_PCT, value: 12 },
      { key: TAXI_SETTING_KEYS.LOCATION_STALE_SEC, value: -5 },
      { key: TAXI_SETTING_KEYS.ACCEPT_WINDOW_LIVE_SEC, value: 'soon' },
      { key: TAXI_SETTING_KEYS.COMMISSION_RATE_PCT + '_unrelated', value: 99 },
    ]);
    const settings = await getTaxiSettings();
    expect(settings.maxDetourKm).toBe(3.5);
    expect(settings.commissionRatePct).toBe(12);
    expect(settings.locationStaleSec).toBe(60);
    expect(settings.acceptWindowLiveSec).toBe(600);
  });
});

describe('Taxi roles and models', () => {
  it('accepts the driver role and still rejects unknown roles', async () => {
    const driver = await makeUser('driver', ['user', 'driver']);
    expect(driver.role).toBe('driver');
    expect(driver.roles).toEqual(expect.arrayContaining(['user', 'driver']));

    await expect(makeUser('pilot', ['pilot'])).rejects.toThrow();
  });

  it('validates seats and GeoJSON points', async () => {
    await expect(makeTrip({ seatsTotal: 2, seatsAvailable: 3 })).rejects.toThrow(
      /seatsAvailable cannot exceed seatsTotal/,
    );
    await expect(
      makeTrip({
        route: {
          geometry: { type: 'LineString', coordinates: [KIGALI] },
        },
      }),
    ).rejects.toThrow();
    await expect(
      makeTrip({
        route: { origin: { type: 'Point', coordinates: [200, -1.9] } },
      }),
    ).rejects.toThrow();
  });
});

describe('Seat holds: no overselling', () => {
  it('lets only one of several simultaneous requests take the last seat', async () => {
    const trip = await makeTrip({ seatsTotal: 1, seatsAvailable: 1 });

    const results = await Promise.all([
      holdSeats(trip._id, 1),
      holdSeats(trip._id, 1),
      holdSeats(trip._id, 1),
      holdSeats(trip._id, 1),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
    const fresh = await TaxiTrip.findById(trip._id);
    expect(fresh!.seatsAvailable).toBe(0);
  });

  it('never sells more seats than exist across many concurrent single-seat holds', async () => {
    const trip = await makeTrip({ seatsTotal: 2, seatsAvailable: 2 });

    const results = await Promise.all(
      Array.from({ length: 8 }, () => holdSeats(trip._id, 1)),
    );

    expect(results.filter(Boolean)).toHaveLength(2);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(0);
  });

  it('refuses a multi-seat hold that does not fit in the remaining seats', async () => {
    const trip = await makeTrip({ seatsTotal: 3, seatsAvailable: 3 });

    const [two, anotherTwo] = await Promise.all([
      holdSeats(trip._id, 2),
      holdSeats(trip._id, 2),
    ]);

    expect([two, anotherTwo].filter(Boolean)).toHaveLength(1);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);
    expect(await holdSeats(trip._id, 2)).toBeNull();
  });

  it('never releases more seats than are currently held', async () => {
    const trip = await makeTrip({ seatsTotal: 4, seatsAvailable: 4 });
    await holdSeats(trip._id, 2);

    const released = await releaseSeats(trip._id, 2);
    expect(released!.seatsAvailable).toBe(4);

    // Nothing is held now: another release is a no-op and cannot inflate seats.
    expect(await releaseSeats(trip._id, 1)).toBeNull();
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(4);
  });
});

describe('Booking lifecycle: guarded transitions, history and seat release', () => {
  it('walks pending -> completed only through the driver steps and records who/when', async () => {
    const trip = await makeTrip();
    const passenger = await makeUser();
    const booking = await makeBooking(trip, passenger);

    // Holding the seat reduces availability immediately.
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(3);

    // A passenger cannot accept their own request.
    expect(
      await transitionBooking({
        bookingId: booking._id,
        to: 'confirmed',
        actorRole: 'passenger',
        actorId: passenger._id,
      }),
    ).toBeNull();

    // A driver cannot skip straight to completed.
    expect(
      await transitionBooking({
        bookingId: booking._id,
        to: 'completed',
        actorRole: 'driver',
        actorId: trip.driver,
      }),
    ).toBeNull();

    const t0 = new Date('2026-12-26T09:00:00Z');
    const accepted = await transitionBooking({
      bookingId: booking._id,
      to: 'confirmed',
      actorRole: 'driver',
      actorId: trip.driver,
      now: t0,
      set: { 'timeline.acceptedAt': t0 },
    });
    expect(accepted!.status).toBe('confirmed');
    expect(accepted!.timeline.acceptedAt?.toISOString()).toBe(t0.toISOString());
    // Confirmation keeps the seat held — it is not released until a terminal state.
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(3);

    for (const to of ['driver_arrived', 'passenger_onboard', 'in_progress', 'completed'] as const) {
      const moved = await transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to,
        actorRole: 'driver',
        actorId: trip.driver,
      });
      expect(moved!.status).toBe(to);
    }

    const finalBooking = await TaxiBooking.findById(booking._id);
    expect(finalBooking!.statusHistory.map((h) => h.status)).toEqual([
      'pending',
      'confirmed',
      'driver_arrived',
      'passenger_onboard',
      'in_progress',
      'completed',
    ]);
    const confirmEntry = finalBooking!.statusHistory[1];
    expect(confirmEntry.byRole).toBe('driver');
    expect(String(confirmEntry.by)).toBe(String(trip.driver));
    expect(confirmEntry.at).toBeInstanceOf(Date);
    expect(finalBooking!.statusHistory[0].byRole).toBe('passenger');

    // Completed trips consume their seats; they are never handed back.
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(3);
    // Completed is terminal.
    expect(
      await transitionBooking({
        bookingId: booking._id,
        to: 'cancelled',
        actorRole: 'admin',
      }),
    ).toBeNull();
  });

  it('releases the seat exactly once when rejection, timeout and cancellation race', async () => {
    const trip = await makeTrip({ seatsTotal: 2, seatsAvailable: 2 });
    const passenger = await makeUser();
    const booking = await makeBooking(trip, passenger);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);

    const racers = await Promise.all([
      transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to: 'rejected',
        actorRole: 'driver',
        actorId: trip.driver,
        reason: 'Too far from my route',
      }),
      transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to: 'expired',
        actorRole: 'system',
        reason: 'No answer before the deadline',
      }),
      transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to: 'cancelled',
        actorRole: 'passenger',
        actorId: passenger._id,
        reason: 'Changed my plans',
      }),
    ]);

    const winners = racers.filter(Boolean);
    expect(winners).toHaveLength(1);

    const freshTrip = await TaxiTrip.findById(trip._id);
    expect(freshTrip!.seatsAvailable).toBe(2); // given back exactly once

    const freshBooking = await TaxiBooking.findById(booking._id);
    expect(freshBooking!.holdReleased).toBe(true);
    expect(freshBooking!.statusHistory).toHaveLength(2);
    expect(freshBooking!.statusHistory[1].byRole).toBe(winners[0]!.statusHistory[1].byRole);

    // A later release attempt is a harmless no-op.
    expect(await releaseBookingSeats(freshBooking!)).toBe(false);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(2);
  });

  it('releases the seat when the driver rejects, with the reason recorded', async () => {
    const trip = await makeTrip({ seatsTotal: 3, seatsAvailable: 3 });
    const passenger = await makeUser();
    const booking = await makeBooking(trip, passenger);

    const rejected = await transitionBookingAndReleaseSeats({
      bookingId: booking._id,
      to: 'rejected',
      actorRole: 'driver',
      actorId: trip.driver,
      reason: 'Car full of luggage',
      now: new Date('2026-12-26T09:01:00Z'),
    });

    expect(rejected!.status).toBe('rejected');
    const last = rejected!.statusHistory[rejected!.statusHistory.length - 1];
    expect(last).toMatchObject({ status: 'rejected', byRole: 'driver', reason: 'Car full of luggage' });
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(3);
  });

  it('releases the seat when an unanswered request expires', async () => {
    const trip = await makeTrip({ seatsTotal: 3, seatsAvailable: 3 });
    const passenger = await makeUser();
    const booking = await makeBooking(trip, passenger);

    // Only the platform may expire a request.
    expect(
      await transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to: 'expired',
        actorRole: 'driver',
        actorId: trip.driver,
      }),
    ).toBeNull();

    const expired = await transitionBookingAndReleaseSeats({
      bookingId: booking._id,
      to: 'expired',
      actorRole: 'system',
      reason: 'Driver did not answer in time',
    });
    expect(expired!.status).toBe('expired');
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(3);
  });

  it('releases the seat when a confirmed passenger is a no-show or cancels', async () => {
    const trip = await makeTrip({ seatsTotal: 2, seatsAvailable: 2 });
    const passengerA = await makeUser();
    const passengerB = await makeUser();

    const a = await makeBooking(trip, passengerA);
    await transitionBooking({
      bookingId: a._id,
      to: 'confirmed',
      actorRole: 'driver',
      actorId: trip.driver,
    });
    const noShow = await transitionBookingAndReleaseSeats({
      bookingId: a._id,
      to: 'no_show',
      actorRole: 'driver',
      actorId: trip.driver,
      reason: 'Waited 10 minutes at the pickup point',
    });
    expect(noShow!.status).toBe('no_show');

    const b = await makeBooking(trip, passengerB);
    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(1);
    await transitionBooking({
      bookingId: b._id,
      to: 'confirmed',
      actorRole: 'driver',
      actorId: trip.driver,
    });
    const cancelled = await transitionBookingAndReleaseSeats({
      bookingId: b._id,
      to: 'cancelled',
      actorRole: 'passenger',
      actorId: passengerB._id,
      reason: 'Driver too far away',
    });
    expect(cancelled!.status).toBe('cancelled');
    expect(cancelled!.statusHistory[cancelled!.statusHistory.length - 1].byRole).toBe('passenger');

    expect((await TaxiTrip.findById(trip._id))!.seatsAvailable).toBe(2);
  });
});

describe('Payment status history (separate from booking status)', () => {
  it('records payment transitions and never turns failed into paid', async () => {
    const trip = await makeTrip({ seatsTotal: 2, seatsAvailable: 2 });
    const passenger = await makeUser();
    const booking = await makeBooking(trip, passenger);

    const processing = await transitionPayment({
      bookingId: booking._id,
      to: 'processing',
      actorRole: 'system',
      actorId: passenger._id,
    });
    expect(processing!.paymentStatus).toBe('processing');
    // Booking status is untouched by payment progress.
    expect(processing!.status).toBe('pending');

    const paid = await transitionPayment({
      bookingId: booking._id,
      to: 'paid',
      actorRole: 'system',
      reason: 'pawaPay deposit confirmed',
      amount: 5000,
    });
    expect(paid!.paymentStatus).toBe('paid');
    expect(paid!.paymentHistory.map((h) => h.status)).toEqual(['pending', 'processing', 'paid']);
    expect(paid!.paymentHistory[2].amount).toBe(5000);
    expect(paid!.paymentHistory[2].byRole).toBe('system');

    // Cannot transition into the same status twice through the guarded update.
    expect(
      await transitionPayment({ bookingId: booking._id, to: 'paid', actorRole: 'system' }),
    ).toBeNull();

    const refundPending = await transitionPayment({
      bookingId: booking._id,
      to: 'refund_pending',
      actorRole: 'system',
      reason: 'driver_rejected',
      amount: 4906,
    });
    expect(refundPending!.paymentStatus).toBe('refund_pending');
    const refunded = await transitionPayment({
      bookingId: booking._id,
      to: 'refunded',
      actorRole: 'system',
      reason: 'refund confirmed by provider',
      amount: 4906,
    });
    expect(refunded!.paymentStatus).toBe('refunded');
    expect(refunded!.paymentHistory.map((h) => h.status)).toEqual([
      'pending',
      'processing',
      'paid',
      'refund_pending',
      'refunded',
    ]);
  });

  it('blocks failed -> paid at the database guard', async () => {
    const trip = await makeTrip({ seatsTotal: 2, seatsAvailable: 2 });
    const passenger = await makeUser();
    const booking = await makeBooking(trip, passenger);

    const failed = await transitionPayment({
      bookingId: booking._id,
      to: 'failed',
      actorRole: 'system',
      reason: 'Provider rejected the collection',
    });
    expect(failed!.paymentStatus).toBe('failed');

    const attempt = await transitionPayment({
      bookingId: booking._id,
      to: 'paid',
      actorRole: 'system',
    });
    expect(attempt).toBeNull();
    const fresh = await TaxiBooking.findById(booking._id);
    expect(fresh!.paymentStatus).toBe('failed');
    expect(fresh!.paymentHistory.map((h) => h.status)).toEqual(['pending', 'failed']);
  });
});

describe('Payment and Refund records for taxi', () => {
  it('supports taxi payments without a bus booking and keeps bus payments working', async () => {
    const trip = await makeTrip();
    const passenger = await makeUser();
    const booking = await makeBooking(trip, passenger);

    const taxiPayment = await Payment.create({
      taxiBooking: booking._id,
      purpose: 'taxi',
      kind: 'collection',
      amount: 5000,
      method: 'mom',
      phone: '+250788000000',
      status: 'paid',
      provider: 'MTN_MOMO_RWA',
    });
    expect(taxiPayment.purpose).toBe('taxi');
    expect(taxiPayment.kind).toBe('collection');
    expect(taxiPayment.booking).toBeUndefined();

    const busPayment = await Payment.create({
      booking: new Types.ObjectId(),
      amount: 3000,
      method: 'mom',
      phone: '+250788000000',
      status: 'paid',
      provider: 'MTN_MOMO_RWA',
    });
    expect(busPayment.purpose).toBe('bus');
    expect(busPayment.kind).toBe('collection');
    expect(busPayment.taxiBooking).toBeUndefined();

    const refund = await Refund.create({
      taxiBooking: booking._id,
      payment: taxiPayment._id,
      passenger: passenger._id,
      amount: 4906,
      paidAmount: 5000,
      transactionFee: 94,
      nonRefundableFare: 0,
      reason: 'driver_rejected',
      status: 'pending',
      requestedByRole: 'system',
    });
    expect(refund.status).toBe('pending');
    expect(refund.amount + refund.transactionFee + refund.nonRefundableFare).toBe(
      refund.paidAmount,
    );

    await expect(
      Refund.create({
        taxiBooking: booking._id,
        amount: 100,
        paidAmount: 5000,
        transactionFee: 1,
        reason: 'not_a_real_reason',
      }),
    ).rejects.toThrow();
  });
});
