import TaxiBooking, { ITaxiBooking } from '../models/TaxiBooking';
import { transitionBookingAndReleaseSeats } from './TaxiSeatService';
import {
  refundTaxiBookingIfEligible,
  verifyPendingTaxiRefunds,
} from './TaxiPaymentService';
import { notifyTaxiUser } from './TaxiNotificationService';
import { getTaxiSettings, TaxiSettings } from './TaxiSettingsService';

/**
 * Expires one pending request whose answer deadline has passed: the booking
 * moves to `expired` (guarded), its seats go back to the trip once, a paid
 * passenger is refunded minus the provider fee, and both sides are notified.
 * Returns the expired booking, or null when nothing was due / already moved.
 */
export async function expireTaxiBookingIfDue(
  booking: ITaxiBooking,
  now: Date = new Date(),
  settings?: TaxiSettings,
): Promise<ITaxiBooking | null> {
  if (booking.status !== 'pending') return null;
  if (new Date(booking.respondBy).getTime() > now.getTime()) return null;

  const expired = await transitionBookingAndReleaseSeats({
    bookingId: booking._id,
    to: 'expired',
    actorRole: 'system',
    reason: 'Driver did not answer before the deadline',
    now,
    set: {
      'timeline.cancelledAt': now,
      cancellation: { by: null, byRole: 'system', reason: 'Request timed out', at: now },
    },
  });
  if (!expired) return null;

  const resolvedSettings = settings ?? (await getTaxiSettings());
  await refundTaxiBookingIfEligible({
    booking: expired,
    trigger: 'request_timeout',
    now,
    freeCancelBeforeMin: resolvedSettings.freeCancelBeforeMin,
  });

  await notifyTaxiUser({
    userId: expired.passenger,
    type: 'taxi_request_expired',
    title: 'Request timed out',
    message: `No driver answered ${expired.referenceCode} in time. Any payment is being refunded (the provider transaction fee is not refundable). Try another car.`,
    taxiBooking: expired._id,
    trip: expired.trip,
    data: { bookingId: String(expired._id), reason: 'timeout' },
  });
  await notifyTaxiUser({
    userId: expired.driver,
    type: 'taxi_request_expired',
    title: 'Request expired',
    message: `Request ${expired.referenceCode} expired because it was not answered in time.`,
    taxiBooking: expired._id,
    trip: expired.trip,
    data: { bookingId: String(expired._id), reason: 'timeout' },
  });

  return expired;
}

/** Sweeps every pending request past its deadline. Returns how many expired. */
export async function expireDueTaxiBookings(now: Date = new Date()): Promise<number> {
  const due = await TaxiBooking.find({
    status: 'pending',
    respondBy: { $lte: now },
  }).limit(200);
  if (due.length === 0) return 0;

  const settings = await getTaxiSettings();
  let count = 0;
  for (const booking of due) {
    try {
      if (await expireTaxiBookingIfDue(booking, now, settings)) count += 1;
    } catch (err) {
      console.warn('[taxi-sweeper] expire failed:', (err as Error).message);
    }
  }
  return count;
}

let sweeping = false;

/** One sweep pass: expire unanswered requests, then confirm in-flight refunds. */
export async function sweepTaxi(now: Date = new Date()): Promise<void> {
  if (sweeping) return;
  sweeping = true;
  try {
    const expired = await expireDueTaxiBookings(now);
    const refunded = await verifyPendingTaxiRefunds();
    if (expired || refunded) {
      console.log(`[taxi-sweeper] expired ${expired} request(s), confirmed ${refunded} refund(s)`);
    }
  } catch (err) {
    console.warn('[taxi-sweeper] sweep error:', (err as Error).message);
  } finally {
    sweeping = false;
  }
}

const SWEEP_INTERVAL_MS = 5_000;
let timer: ReturnType<typeof setInterval> | null = null;

export function startTaxiSweeper(intervalMs: number = SWEEP_INTERVAL_MS): void {
  if (timer) return;
  console.log(`[taxi-sweeper] Running every ${Math.round(intervalMs / 1000)}s (request expiry, refund confirmation).`);
  timer = setInterval(() => void sweepTaxi(), intervalMs);
  void sweepTaxi();
}

export function stopTaxiSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
