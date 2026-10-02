import mongoose, { Schema, Document } from 'mongoose';

export interface IPayoutBatch extends Document {
  batchId: string;
  totalAmount: number;
  bookingCount: number;
  bookingIds: mongoose.Types.ObjectId[];
  phoneNumber: string;
  method: 'mom' | 'airtel' | 'mpesa';
  payoutId: string;
  /**
   * `processing` — row created and money requested from pawaPay, outcome not
   *   yet known. Exists so a crash mid-payout still leaves an audit trail and
   *   the reconciler can pick the row up.
   * `submitted` — pawaPay accepted the instruction, awaiting settlement.
   * `skipped` — refused before dispatch (e.g. insufficient wallet balance).
   */
  status: 'processing' | 'submitted' | 'completed' | 'failed' | 'skipped';
  /** Admin who authorised this payout (absent on pre-Phase-4 nightly batches). */
  requestedBy?: mongoose.Types.ObjectId;
  /** Denormalised actor identity, so the trail survives account deletion. */
  requestedByLabel?: string;
  balanceBefore?: number;
  balanceAfter?: number;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

const payoutBatchSchema = new Schema<IPayoutBatch>(
  {
    batchId: { type: String, required: true, unique: true },
    totalAmount: { type: Number, required: true, min: 0 },
    bookingCount: { type: Number, required: true, min: 0 },
    bookingIds: [{ type: Schema.Types.ObjectId, ref: 'Booking' }],
    phoneNumber: { type: String, required: true },
    method: { type: String, enum: ['mom', 'airtel', 'mpesa'], default: 'mom' },
    payoutId: { type: String, required: true },
    status: { type: String, enum: ['processing', 'submitted', 'completed', 'failed', 'skipped'], default: 'submitted' },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    requestedByLabel: { type: String },
    balanceBefore: { type: Number },
    balanceAfter: { type: Number },
    error: { type: String },
  },
  { timestamps: true }
);

payoutBatchSchema.index({ status: 1 });
payoutBatchSchema.index({ createdAt: -1 });

export default mongoose.model<IPayoutBatch>('PayoutBatch', payoutBatchSchema);
