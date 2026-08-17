import mongoose, { Schema, Document } from 'mongoose';

export interface IPayoutBatch extends Document {
  batchId: string;
  totalAmount: number;
  bookingCount: number;
  bookingIds: mongoose.Types.ObjectId[];
  phoneNumber: string;
  method: 'mom' | 'airtel' | 'mpesa';
  payoutId: string;
  status: 'submitted' | 'completed' | 'failed' | 'skipped';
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
    status: { type: String, enum: ['submitted', 'completed', 'failed', 'skipped'], default: 'submitted' },
    balanceBefore: { type: Number },
    balanceAfter: { type: Number },
    error: { type: String },
  },
  { timestamps: true }
);

payoutBatchSchema.index({ status: 1 });
payoutBatchSchema.index({ createdAt: -1 });

export default mongoose.model<IPayoutBatch>('PayoutBatch', payoutBatchSchema);
