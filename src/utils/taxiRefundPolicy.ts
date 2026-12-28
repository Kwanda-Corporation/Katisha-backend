/**
 * Taxi refund policy (RWF, whole francs).
 *
 * Agreed rules:
 *  - The payment provider's transaction fee (the deposit fee pawaPay keeps on
 *    the collection) is NEVER refunded. Every refund is net of that fee.
 *  - Driver rejects the request, the request times out unanswered, the driver
 *    cancels, or the vehicle breaks down before pickup: the passenger gets the
 *    whole fare back, minus the transaction fee.
 *  - Passenger cancels:
 *      • while the request is still pending            -> refund minus fee
 *      • a scheduled trip, at least `freeCancelBeforeMin` before pickup
 *                                                      -> refund minus fee
 *      • once a driver is confirmed on a live trip, or inside the late-cancel
 *        window, or after arrival / boarding            -> no refund
 *  - Passenger no-show                                  -> no refund
 *  - Vehicle breakdown after pickup: the uncompleted share of the fare is
 *    refunded (pro-rata by distance), minus the transaction fee.
 *  - A payment that was never received (pending / processing / failed) is
 *    never refunded and is never treated as paid.
 */

export type TaxiRefundTrigger =
  | 'driver_rejected'
  | 'request_timeout'
  | 'driver_cancelled'
  | 'passenger_cancelled'
  | 'passenger_no_show'
  | 'vehicle_breakdown_before_pickup'
  | 'vehicle_breakdown_after_pickup';

export interface TaxiRefundInput {
  trigger: TaxiRefundTrigger;
  paymentStatus: string;
  /** Amount actually collected from the passenger, in RWF. */
  paidAmount: number;
  /** Provider fee retained from the collection; computed from the rate if omitted. */
  transactionFee?: number;
  /** Provider deposit fee rate (fraction of the collected amount). */
  depositFeeRate?: number;
  /** Current booking status, used by passenger cancellation rules. */
  bookingStatus?: string;
  /** Pickup time for scheduled trips; undefined for live (on-demand) trips. */
  scheduledPickupAt?: Date | string | null;
  /** "Now" — injectable for tests. */
  now?: Date;
  /** Free cancellation window before scheduled pickup (minutes). */
  freeCancelBeforeMin?: number;
  /** Share of the route completed (0–1) when a vehicle breaks down en route. */
  completedDistanceFraction?: number;
}

export interface TaxiRefundDecision {
  /** True when money should actually be returned to the passenger. */
  eligible: boolean;
  /** Whole RWF to refund (never includes the transaction fee). */
  amount: number;
  /** Provider transaction fee retained (non-refundable). */
  transactionFee: number;
  /** Fare retained because of late cancellation / no-show / already ridden part. */
  nonRefundableFare: number;
  trigger: TaxiRefundTrigger;
  /** Short machine-readable explanation of the rule that decided this. */
  rule: string;
}

export const DEFAULT_FREE_CANCEL_BEFORE_MIN = 60;
/** Mirrors env.pawapayDepositFeeRate default. */
export const DEFAULT_DEPOSIT_FEE_RATE = 0.018791;

const RECEIVED_PAYMENT_STATUSES = [
  'paid',
  'refund_pending',
  'refunded',
  'partially_refunded',
  'refund_failed',
];

function roundRwf(value: number): number {
  return Math.floor((Number(value) || 0) + 0.5);
}

/** Provider fee kept on a collection of `paidAmount` RWF. */
export function computeTransactionFee(
  paidAmount: number,
  depositFeeRate: number = DEFAULT_DEPOSIT_FEE_RATE,
): number {
  const amount = Number(paidAmount);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const rate = Number.isFinite(depositFeeRate) && depositFeeRate > 0 ? depositFeeRate : 0;
  return Math.min(roundRwf(amount), roundRwf(amount * rate));
}

function noRefund(
  trigger: TaxiRefundTrigger,
  rule: string,
  transactionFee: number,
  nonRefundableFare = 0,
): TaxiRefundDecision {
  return {
    eligible: false,
    amount: 0,
    transactionFee,
    nonRefundableFare,
    trigger,
    rule,
  };
}

export function decideTaxiRefund(input: TaxiRefundInput): TaxiRefundDecision {
  const trigger = input.trigger;
  const paidAmount = roundRwf(Math.max(0, Number(input.paidAmount) || 0));

  // Nothing was received: never refund, never pretend it was paid.
  if (
    !RECEIVED_PAYMENT_STATUSES.includes(String(input.paymentStatus)) ||
    paidAmount <= 0
  ) {
    return noRefund(trigger, 'payment_not_received', 0, 0);
  }

  const transactionFee =
    input.transactionFee !== undefined
      ? Math.min(paidAmount, Math.max(0, roundRwf(input.transactionFee)))
      : computeTransactionFee(paidAmount, input.depositFeeRate ?? DEFAULT_DEPOSIT_FEE_RATE);

  // Everything that can be returned once the fee is kept.
  const refundablePool = Math.max(0, paidAmount - transactionFee);

  const fullMinusFee = (rule: string): TaxiRefundDecision => ({
    eligible: refundablePool > 0,
    amount: refundablePool,
    transactionFee,
    nonRefundableFare: 0,
    trigger,
    rule,
  });

  switch (trigger) {
    case 'driver_rejected':
      return fullMinusFee('driver_rejected_full_refund_minus_fee');
    case 'request_timeout':
      return fullMinusFee('request_timeout_full_refund_minus_fee');
    case 'driver_cancelled':
      return fullMinusFee('driver_cancelled_full_refund_minus_fee');
    case 'vehicle_breakdown_before_pickup':
      return fullMinusFee('breakdown_before_pickup_full_refund_minus_fee');

    case 'passenger_cancelled': {
      const status = String(input.bookingStatus || 'pending');
      // Before a driver is assigned the passenger can always cancel free.
      if (status === 'pending') {
        return fullMinusFee('passenger_cancelled_while_pending_full_refund_minus_fee');
      }
      // After a driver is assigned only a scheduled trip, outside the late
      // cancellation window, is refundable.
      if (status === 'confirmed' && input.scheduledPickupAt) {
        const pickup = new Date(input.scheduledPickupAt).getTime();
        const now = (input.now ?? new Date()).getTime();
        const windowMs =
          (input.freeCancelBeforeMin ?? DEFAULT_FREE_CANCEL_BEFORE_MIN) * 60_000;
        if (Number.isFinite(pickup) && now <= pickup - windowMs) {
          return fullMinusFee('passenger_cancelled_scheduled_early_full_refund_minus_fee');
        }
      }
      return noRefund(
        trigger,
        'passenger_cancelled_late_or_driver_en_route_no_refund',
        transactionFee,
        refundablePool,
      );
    }

    case 'passenger_no_show':
      return noRefund(
        trigger,
        'passenger_no_show_no_refund',
        transactionFee,
        refundablePool,
      );

    case 'vehicle_breakdown_after_pickup': {
      const raw = Number(input.completedDistanceFraction);
      const completed = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0;
      const amount = roundRwf(refundablePool * (1 - completed));
      return {
        eligible: amount > 0,
        amount,
        transactionFee,
        nonRefundableFare: refundablePool - amount,
        trigger,
        rule: 'breakdown_after_pickup_prorata_refund_minus_fee',
      };
    }

    default:
      return noRefund(trigger, 'unknown_trigger', transactionFee, refundablePool);
  }
}
