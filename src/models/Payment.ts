import mongoose, { Schema, Document } from 'mongoose';

export interface IPayment extends Document {
  /** Bus booking this payment belongs to (absent for taxi payments). */
  booking?: mongoose.Types.ObjectId;
  /** Taxi booking this payment belongs to (absent for bus payments). */
  taxiBooking?: mongoose.Types.ObjectId;
  /** Which product the payment is for. Defaults to `bus` for legacy rows. */
  purpose: 'bus' | 'taxi';
  /** Collection from the passenger, or a refund sent back to them. */
  kind: 'collection' | 'refund';
  /** For refunds: the original collection payment. */
  parentPayment?: mongoose.Types.ObjectId;
  /** Amount in `currency` (local payment currency). */
  amount: number;
  currency: string;
  /** ISO3 country of the payment provider. */
  country?: string;
  /** RWF value of one unit of `currency` at initiation. */
  fxRate?: number;
  method: string;
  phone: string;
  status: 'pending' | 'processing' | 'paid' | 'failed' | 'refunded';
  provider: string;
  transactionId?: string;
  depositId?: string;
  payoutId?: string;
  clientReference?: string;
  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    booking: { type: Schema.Types.ObjectId, ref: 'Booking' },
    taxiBooking: { type: Schema.Types.ObjectId, ref: 'TaxiBooking' },
    purpose: { type: String, enum: ['bus', 'taxi'], default: 'bus' },
    kind: { type: String, enum: ['collection', 'refund'], default: 'collection' },
    parentPayment: { type: Schema.Types.ObjectId, ref: 'Payment' },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'RWF' },
    country: { type: String },
    fxRate: { type: Number },
    method: { type: String, required: true },
    phone: { type: String, required: true },
    status: { type: String, enum: ['pending', 'processing', 'paid', 'failed', 'refunded'], default: 'pending' },
    provider: { type: String, required: true },
    transactionId: { type: String },
    depositId: { type: String },
    payoutId: { type: String },
    clientReference: { type: String },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

paymentSchema.index({ booking: 1 });
paymentSchema.index({ taxiBooking: 1, kind: 1 });
paymentSchema.index({ parentPayment: 1 });
paymentSchema.index({ depositId: 1 });
paymentSchema.index({ status: 1 });

export default mongoose.model<IPayment>('Payment', paymentSchema);
