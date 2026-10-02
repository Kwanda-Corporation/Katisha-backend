import mongoose, { Schema, Document } from 'mongoose';

export type PromoterPayoutStatus =
  | 'pending'
  | 'processing'
  | 'paid'
  | 'failed'
  | 'reversed';

/**
 * Promoter earnings payout. Distinct from the agency-facing `PayoutBatch`,
 * which distributes ticket revenue to operators.
 */
export interface IPromoterPayout extends Document {
  promoter: mongoose.Types.ObjectId;
  reference: string;
  amount: number;
  currency: string;
  method: 'mom' | 'airtel';
  /** Mobile money number paid to; snapshot of the promoter's payout phone. */
  phone: string;
  status: PromoterPayoutStatus;
  /** Commission rows covered by this payout. */
  commissions: mongoose.Types.ObjectId[];
  commissionCount: number;
  /** Split of the total, for a transparent earnings statement. */
  breakdown?: {
    gross: number;
    reversed: number;
    net: number;
  };
  provider?: string;
  providerReference?: string;
  failureReason?: string;
  attempts: number;
  lastAttemptAt?: Date;
  processedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const promoterPayoutSchema = new Schema<IPromoterPayout>(
  {
    promoter: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    reference: { type: String, required: true, unique: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'RWF' },
    method: { type: String, enum: ['mom', 'airtel'], default: 'mom' },
    phone: { type: String, required: true },
    status: { type: String, enum: ['pending', 'processing', 'paid', 'failed', 'reversed'], default: 'pending', index: true },
    commissions: { type: [Schema.Types.ObjectId], ref: 'PromoterCommission' },
    commissionCount: { type: Number, default: 0 },
    breakdown: {
      gross: { type: Number, default: 0 },
      reversed: { type: Number, default: 0 },
      net: { type: Number, default: 0 },
    },
    provider: { type: String },
    providerReference: { type: String },
    failureReason: { type: String },
    attempts: { type: Number, default: 0 },
    lastAttemptAt: { type: Date },
    processedAt: { type: Date },
  },
  { timestamps: true }
);

promoterPayoutSchema.index({ promoter: 1, createdAt: -1 });
promoterPayoutSchema.index({ status: 1, createdAt: 1 });

export default mongoose.model<IPromoterPayout>('PromoterPayout', promoterPayoutSchema);
