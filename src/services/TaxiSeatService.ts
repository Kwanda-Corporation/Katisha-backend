import { Types } from 'mongoose';
import TaxiTrip, { ITaxiTrip } from '../models/TaxiTrip';
import TaxiBooking, { ITaxiBooking } from '../models/TaxiBooking';
import {
  allowedBookingSourceStatuses,
  allowedPaymentSourceStatuses,
  isTaxiSeatReleasingStatus,
  TaxiActorRole,
  TaxiBookingStatus,
  TaxiPaymentStatus,
} from '../utils/taxiStatus';

/**
 * Atomic seat accounting and guarded status transitions for taxi bookings.
 *
 * Why this file exists: a seat is a scarce resource shared by concurrent
 * requests. Every mutation below is a single conditional MongoDB update
 * (`findOneAndUpdate` with the precondition in the filter). MongoDB applies
 * each document update atomically, so two requests racing for the last seat
 * cannot both succeed, and a retried rejection/timeout/cancellation cannot
 * hand the same seat back twice.
 */

type Id = Types.ObjectId | string;

function wholeSeats(count: number): number {
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 1) {
    throw new Error('Seat count must be a positive whole number');
  }
  return n;
}

/**
 * Takes `count` seats off the trip if (and only if) at least `count` are still
 * free. Returns the updated trip, or null when the seats were not available
 * (someone else got them first, or the trip is gone).
 */
export async function holdSeats(tripId: Id, count: number): Promise<ITaxiTrip | null> {
  const n = wholeSeats(count);
  return TaxiTrip.findOneAndUpdate(
    { _id: tripId, seatsAvailable: { $gte: n } },
    { $inc: { seatsAvailable: -n } },
    { new: true },
  );
}

/**
 * Gives `count` seats back, guarded so the trip can never be credited more
 * seats than are currently held (held = seatsTotal - seatsAvailable). Returns
 * null when there is nothing left to release, which makes double releases
 * harmless no-ops.
 */
export async function releaseSeats(tripId: Id, count: number): Promise<ITaxiTrip | null> {
  const n = wholeSeats(count);
  return TaxiTrip.findOneAndUpdate(
    {
      _id: tripId,
      $expr: { $gte: [{ $subtract: ['$seatsTotal', '$seatsAvailable'] }, n] },
    },
    { $inc: { seatsAvailable: n } },
    { new: true },
  );
}

/* -------------------------------------------------------------------------- */
/*                            Booking status changes                          */
/* -------------------------------------------------------------------------- */

export interface BookingTransitionInput {
  bookingId: Id;
  to: TaxiBookingStatus;
  actorRole: TaxiActorRole;
  actorId?: Id | null;
  reason?: string;
  now?: Date;
  /** Extra fields written in the same atomic update (timeline.*, cancellation, …). */
  set?: Record<string, unknown>;
}

/**
 * Moves a booking to `to` only if its current status allows that move AND the
 * actor's role is allowed to make it. Records the change in `statusHistory`
 * with who/when/why. Returns the updated booking, or null when the guarded
 * transition did not apply (wrong state, wrong actor, or already moved).
 */
export async function transitionBooking(
  input: BookingTransitionInput,
): Promise<ITaxiBooking | null> {
  const sources = allowedBookingSourceStatuses(input.to, input.actorRole);
  if (sources.length === 0) return null;

  const at = input.now ?? new Date();
  const update: Record<string, any> = {
    $set: { ...(input.set ?? {}), status: input.to },
    $push: {
      statusHistory: {
        status: input.to,
        at,
        by: input.actorId ?? null,
        byRole: input.actorRole,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    },
  };

  return TaxiBooking.findOneAndUpdate(
    { _id: input.bookingId, status: { $in: sources } },
    update,
    { new: true },
  );
}

/**
 * Releases the seats a booking holds, exactly once. `holdReleased` is claimed
 * with an atomic `false -> true` flip, so concurrent terminal transitions on
 * the same booking can never double-credit the trip.
 */
export async function releaseBookingSeats(
  booking: Pick<ITaxiBooking, '_id' | 'trip' | 'passengers'>,
): Promise<boolean> {
  const claimed = await TaxiBooking.findOneAndUpdate(
    { _id: booking._id, holdReleased: false },
    { $set: { holdReleased: true } },
    { new: true },
  );
  if (!claimed) return false;
  await releaseSeats(claimed.trip, claimed.passengers);
  return true;
}

/**
 * Terminal convenience wrapper: performs the guarded transition and, when the
 * new status ends the booking's claim on its seats (rejected, expired,
 * cancelled, no_show), gives those seats back to the trip once.
 */
export async function transitionBookingAndReleaseSeats(
  input: BookingTransitionInput,
): Promise<ITaxiBooking | null> {
  const booking = await transitionBooking(input);
  if (!booking) return null;
  if (isTaxiSeatReleasingStatus(booking.status)) {
    await releaseBookingSeats(booking);
  }
  return booking;
}

/* -------------------------------------------------------------------------- */
/*                            Payment status changes                          */
/* -------------------------------------------------------------------------- */

export interface PaymentTransitionInput {
  bookingId: Id;
  to: TaxiPaymentStatus;
  actorRole: TaxiActorRole;
  actorId?: Id | null;
  reason?: string;
  /** Amount tied to the event in RWF (paid amount, refunded amount, …). */
  amount?: number;
  now?: Date;
  set?: Record<string, unknown>;
}

/**
 * Moves a booking's `paymentStatus` only along allowed edges of the payment
 * state machine (notably: there is no path from `failed` to `paid`), and logs
 * the change in `paymentHistory`. Returns null when the guarded update did not
 * apply.
 */
export async function transitionPayment(
  input: PaymentTransitionInput,
): Promise<ITaxiBooking | null> {
  const sources = allowedPaymentSourceStatuses(input.to);
  if (sources.length === 0) return null;

  const at = input.now ?? new Date();
  const update: Record<string, any> = {
    $set: { ...(input.set ?? {}), paymentStatus: input.to },
    $push: {
      paymentHistory: {
        status: input.to,
        at,
        by: input.actorId ?? null,
        byRole: input.actorRole,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.amount !== undefined ? { amount: input.amount } : {}),
      },
    },
  };

  return TaxiBooking.findOneAndUpdate(
    { _id: input.bookingId, paymentStatus: { $in: sources } },
    update,
    { new: true },
  );
}
