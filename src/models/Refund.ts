import mongoose, { Schema, Document } from 'mongoose';

export const REFUND_REASONS = [
  'driver_rejected',
  'request_timeout',
  'driver_cancelled',
  'passenger_cancelled',
  'vehicle_breakdown_before_pickup',
  'vehicle_breakdown_after_pickup',
  'other',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const REFUND_STATUSES = ['pending', 'processing', 'refunded', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/**
 * A refund owed back to a passenger. Kept as its own record (not a flag on the
 * payment) so the breakdown is explicit and auditable:
 *
 *   paidAmount = amount + transactionFee + nonRefundableFare
 *
 * `transactionFee` is the provider fee Katisha keeps on every refund, and
 * `nonRefundableFare` is fare retained under the cancellation policy (late
 * cancel, no-show, distance already ridden).
 *
 * A refund is only marked `refunded` once the provider confirms it (or, when
 * there is no provider refund API, when an admin records the manual payout).
 */
export interface IRefund extends Document {
  /** Bus booking refunds (future reuse). */
  booking?: mongoose.Types.ObjectId;
  taxiBooking?: mongoose.Types.ObjectId;
  /** Original collection payment. */
  payment?: mongoose.Types.ObjectId;
  passenger?: mongoose.Types.ObjectId;

  amount: number;
  currency: 'RWF';
  paidAmount: number;
  transactionFee: number;
  nonRefundableFare: number;
  reason: RefundReason;
  detail?: string;

  status: RefundStatus;
  /** Provider refund id once the refund was submitted. */
  providerRefundId?: string;
  requestedBy?: mongoose.Types.ObjectId;
  requestedByRole?: string;
  processedAt?: Date;
  failureReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const refundSchema = new Schema<IRefund>(
  {
    booking: { type: Schema.Types.ObjectId, ref: 'Booking' },
    taxiBooking: { type: Schema.Types.ObjectId, ref: 'TaxiBooking' },
    payment: { type: Schema.Types.ObjectId, ref: 'Payment' },
    passenger: { type: Schema.Types.ObjectId, ref: 'User' },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, enum: ['RWF'], default: 'RWF' },
    paidAmount: { type: Number, required: true, min: 0 },
    transactionFee: { type: Number, required: true, min: 0 },
    nonRefundableFare: { type: Number, required: true, min: 0, default: 0 },
    reason: { type: String, enum: REFUND_REASONS, required: true },
    detail: { type: String },
    status: { type: String, enum: REFUND_STATUSES, default: 'pending', index: true },
    providerRefundId: { type: String },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    requestedByRole: { type: String },
    processedAt: { type: Date },
    failureReason: { type: String },
  },
  { timestamps: true },
);

refundSchema.index({ taxiBooking: 1, createdAt: -1 });
refundSchema.index({ booking: 1 });
refundSchema.index({ payment: 1 });

export default mongoose.model<IRefund>('Refund', refundSchema);
