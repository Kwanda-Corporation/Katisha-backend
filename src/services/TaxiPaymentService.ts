import { env } from '../config/env';
import Payment, { IPayment } from '../models/Payment';
import Refund, { IRefund } from '../models/Refund';
import TaxiBooking, { ITaxiBooking } from '../models/TaxiBooking';
import { paymentService } from './PaymentService';
import {
  transitionBookingAndReleaseSeats,
  transitionPayment,
} from './TaxiSeatService';
import { notifyTaxiUser } from './TaxiNotificationService';
import {
  decideTaxiRefund,
  TaxiRefundTrigger,
} from '../utils/taxiRefundPolicy';
import {
  DEFAULT_FREE_CANCEL_BEFORE_MIN,
} from '../utils/taxiRefundPolicy';

/**
 * Taxi money flows: collection confirmation, refunds (net of the
 * non-refundable provider transaction fee), and provider payout verification.
 *
 * Invariants enforced here:
 *  - A failed payment can never become paid (guarded payment state machine).
 *  - The transaction fee is never part of a refund (`decideTaxiRefund`).
 *  - A booking only becomes `refunded` / `partially_refunded` once the refund
 *    payout is confirmed; until then the booking sits at `refund_pending`.
 */

export type TaxiDepositFinalizeResult = 'paid' | 'failed' | 'processing' | null;

/** Request a Mobile Money collection for a freshly created taxi booking. */
export async function initiateTaxiPayment(params: {
  booking: ITaxiBooking;
  phone: string;
  method?: string;
  provider?: string;
  country?: string;
}): Promise<{ payment: IPayment; status: 'processing' | 'paid' }> {
  const { booking } = params;
  try {
    const result = await paymentService.initiateCollection({
      amount: booking.fare.total,
      currency: booking.fare.currency,
      phoneNumber: params.phone,
      method: params.method || 'mom',
      provider: params.provider,
      country: params.country || 'RWA',
      taxiBookingId: String(booking._id),
    });

    const payment: IPayment = result.payment;
    const immediatelyPaid = payment.status === 'paid';

    await transitionPayment({
      bookingId: booking._id,
      to: immediatelyPaid ? 'paid' : 'processing',
      actorRole: 'system',
      reason: immediatelyPaid
        ? 'Collection confirmed immediately'
        : 'Collection submitted to the payment provider',
      amount: payment.amount,
      set: { paymentRef: String(payment._id) },
    });

    return { payment, status: immediatelyPaid ? 'paid' : 'processing' };
  } catch (error: any) {
    // Record the failure on the booking (pending -> failed) and surface it.
    await transitionPayment({
      bookingId: booking._id,
      to: 'failed',
      actorRole: 'system',
      reason: String(error?.message || 'Payment initiation failed').slice(0, 300),
    });
    throw error;
  }
}

/**
 * Applies an authoritative provider status (webhook callback or polling) to a
 * taxi collection. Idempotent: once the booking left pending/processing the
 * call is a no-op.
 */
export async function applyTaxiDepositStatus(
  payment: IPayment,
  rawStatus: string,
): Promise<TaxiDepositFinalizeResult> {
  const status = String(rawStatus || '').toUpperCase();
  const booking = payment.taxiBooking ? await TaxiBooking.findById(payment.taxiBooking) : null;
  if (!booking) return null;
  if (booking.paymentStatus !== 'pending' && booking.paymentStatus !== 'processing') {
    return null;
  }

  if (status === 'COMPLETED') {
    const paid = await transitionPayment({
      bookingId: booking._id,
      to: 'paid',
      actorRole: 'system',
      reason: 'Provider confirmed the deposit',
      amount: payment.amount,
      set: { paymentRef: String(payment._id) },
    });
    if (!paid) return null;
    payment.status = 'paid';
    if (!payment.transactionId) payment.transactionId = `PAY-${Date.now()}`;
    await payment.save();

    await notifyTaxiUser({
      userId: paid.passenger,
      type: 'taxi_payment_received',
      title: 'Payment received',
      message: `We received RWF ${payment.amount} for taxi booking ${paid.referenceCode}.`,
      taxiBooking: paid._id,
      trip: paid.trip,
      data: { bookingId: String(paid._id), amount: payment.amount },
    });
    return 'paid';
  }

  if (['FAILED', 'REJECTED', 'EXPIRED', 'NOT_FOUND'].includes(status)) {
    const now = new Date();
    const failed = await transitionPayment({
      bookingId: booking._id,
      to: 'failed',
      actorRole: 'system',
      reason: `Provider reported ${status}`,
    });
    payment.status = 'failed';
    await payment.save();
    if (!failed) return null;

    // The request cannot proceed unpaid: cancel it and give the seats back.
    const cancelled = await transitionBookingAndReleaseSeats({
      bookingId: booking._id,
      to: 'cancelled',
      actorRole: 'system',
      reason: 'Payment failed',
      now,
      set: {
        'timeline.cancelledAt': now,
        cancellation: { by: null, byRole: 'system', reason: 'Payment failed', at: now },
      },
    });
    if (cancelled) {
      await notifyTaxiUser({
        userId: cancelled.passenger,
        type: 'taxi_payment_failed',
        title: 'Payment failed',
        message: `Your payment for taxi booking ${cancelled.referenceCode} did not go through. No money was taken and your seats were released.`,
        taxiBooking: cancelled._id,
        trip: cancelled.trip,
        data: { bookingId: String(cancelled._id) },
      });
      await notifyTaxiUser({
        userId: cancelled.driver,
        type: 'taxi_request_withdrawn',
        title: 'Request withdrawn',
        message: `Request ${cancelled.referenceCode} was withdrawn because the passenger's payment failed.`,
        taxiBooking: cancelled._id,
        trip: cancelled.trip,
        data: { bookingId: String(cancelled._id) },
      });
    }
    return 'failed';
  }

  return 'processing';
}

export interface RefundTaxiBookingInput {
  booking: ITaxiBooking;
  trigger: TaxiRefundTrigger;
  now?: Date;
  /** Free cancellation window override (minutes); defaults to the setting. */
  freeCancelBeforeMin?: number;
  completedDistanceFraction?: number;
  /**
   * Booking status to judge the cancellation policy against. Passenger
   * cancellation passes the status the booking had before it was cancelled
   * (pending vs confirmed matters for the refund rule).
   */
  bookingStatusAtCancellation?: string;
}

/**
 * Evaluates the refund policy for a booked trip and, when money is owed,
 * creates the Refund record, moves the booking to `refund_pending` and sends
 * the refund payout to the passenger's Mobile Money number.
 *
 * Returns the Refund when one was created, otherwise null (nothing owed or
 * nothing was ever paid).
 */
export async function refundTaxiBookingIfEligible(
  input: RefundTaxiBookingInput,
): Promise<IRefund | null> {
  const now = input.now ?? new Date();
  const booking = await TaxiBooking.findById(input.booking._id);
  if (!booking) return null;

  const payment = await Payment.findOne({
    taxiBooking: booking._id,
    purpose: 'taxi',
    kind: 'collection',
  }).sort({ createdAt: -1 });

  const decision = decideTaxiRefund({
    trigger: input.trigger,
    paymentStatus: booking.paymentStatus,
    paidAmount: payment?.amount ?? booking.fare.total,
    depositFeeRate: env.pawapayDepositFeeRate,
    bookingStatus: input.bookingStatusAtCancellation ?? booking.status,
    scheduledPickupAt: booking.scheduledPickupAt ?? null,
    now,
    freeCancelBeforeMin: input.freeCancelBeforeMin ?? DEFAULT_FREE_CANCEL_BEFORE_MIN,
    completedDistanceFraction: input.completedDistanceFraction,
  });

  if (!decision.eligible || decision.amount <= 0) return null;

  const refund = await Refund.create({
    taxiBooking: booking._id,
    payment: payment?._id,
    passenger: booking.passenger,
    amount: decision.amount,
    currency: 'RWF',
    paidAmount: Math.round(payment?.amount ?? booking.fare.total),
    transactionFee: decision.transactionFee,
    nonRefundableFare: decision.nonRefundableFare,
    reason: decision.trigger,
    detail: decision.rule,
    status: 'pending',
    requestedByRole: 'system',
  });

  const moved = await transitionPayment({
    bookingId: booking._id,
    to: 'refund_pending',
    actorRole: 'system',
    reason: `Refund requested (${decision.trigger})`,
    amount: decision.amount,
  });
  if (!moved) {
    // Another actor already started a refund (or payment state changed).
    await Refund.deleteOne({ _id: refund._id }).catch(() => {});
    return null;
  }

  if (!payment?.phone) {
    // No destination number on record: keep the refund pending for manual handling.
    return refund;
  }

  try {
    const payout = await paymentService.initiateRefundPayout({
      refundId: String(refund._id),
      amount: decision.amount,
      currency: 'RWF',
      phoneNumber: payment.phone,
      method: payment.method,
      provider: payment.provider,
    });
    refund.providerRefundId = payout.payoutId;
    refund.status = payout.completed ? 'refunded' : 'processing';
    if (payout.completed) refund.processedAt = new Date();
    await refund.save();
    if (payout.completed) await finalizeTaxiRefund(refund);
    return refund;
  } catch (error: any) {
    refund.status = 'failed';
    refund.failureReason = String(error?.message || 'Refund payout failed').slice(0, 300);
    await refund.save();
    await transitionPayment({
      bookingId: booking._id,
      to: 'refund_failed',
      actorRole: 'system',
      reason: refund.failureReason,
    });
    return refund;
  }
}

/**
 * Marks a refund as completed and moves the booking's payment status to
 * `refunded` (or `partially_refunded` when part of the fare was retained under
 * the cancellation policy). Notifies the passenger with the exact breakdown.
 */
export async function finalizeTaxiRefund(refund: IRefund): Promise<void> {
  if (refund.status !== 'refunded') {
    refund.status = 'refunded';
    refund.processedAt = refund.processedAt ?? new Date();
    await refund.save();
  }
  if (!refund.taxiBooking) return;

  const booking = await TaxiBooking.findById(refund.taxiBooking);
  if (!booking) return;

  const target = refund.nonRefundableFare > 0 ? 'partially_refunded' : 'refunded';
  const moved = await transitionPayment({
    bookingId: booking._id,
    to: target,
    actorRole: 'system',
    reason: `Refund confirmed (${refund.reason})`,
    amount: refund.amount,
  });
  if (!moved) return;

  const feeNote =
    refund.transactionFee > 0
      ? ` The provider transaction fee of RWF ${refund.transactionFee} is not refundable.`
      : '';
  const retainedNote =
    refund.nonRefundableFare > 0
      ? ` RWF ${refund.nonRefundableFare} of the fare was retained under the cancellation policy.`
      : '';
  await notifyTaxiUser({
    userId: booking.passenger,
    type: 'taxi_refund',
    title: 'Refund sent',
    message: `RWF ${refund.amount} was sent back to your Mobile Money for ${booking.referenceCode}.${feeNote}${retainedNote}`,
    taxiBooking: booking._id,
    trip: booking.trip,
    data: {
      bookingId: String(booking._id),
      refundAmount: refund.amount,
      transactionFee: refund.transactionFee,
      nonRefundableFare: refund.nonRefundableFare,
    },
  });
}

/** Polls provider status for refund payouts that are still in flight. */
export async function verifyPendingTaxiRefunds(): Promise<number> {
  const pending = await Refund.find({
    taxiBooking: { $exists: true },
    status: 'processing',
    providerRefundId: { $exists: true, $nin: [null, ''] },
  }).limit(50);

  let finalized = 0;
  for (const refund of pending) {
    try {
      const { status } = await paymentService.verifyPayout(String(refund.providerRefundId));
      if (status === 'COMPLETED') {
        await finalizeTaxiRefund(refund);
        finalized += 1;
      } else if (['FAILED', 'REJECTED', 'CANCELLED'].includes(status)) {
        refund.status = 'failed';
        refund.failureReason = `Provider reported ${status}`;
        await refund.save();
        await transitionPayment({
          bookingId: refund.taxiBooking!,
          to: 'refund_failed',
          actorRole: 'system',
          reason: refund.failureReason,
        });
      }
    } catch (err) {
      console.warn('[taxi-refund] verification failed:', (err as Error).message);
    }
  }
  return finalized;
}
