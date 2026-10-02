import mongoose, { Schema, Document } from 'mongoose';

export type CommissionStatus = 'pending' | 'earned' | 'paid' | 'reversed';

/**
 * A single promoter commission against one booking.
 *
 * Idempotency is enforced by the unique index on `booking`: commission
 * capture can be called from the payment webhook, the MoMo review queue and a
 * retry without ever double-crediting the promoter.
 */
export interface IPromoterCommission extends Document {
  promoter: mongoose.Types.ObjectId;
  customer: mongoose.Types.ObjectId;
  booking: mongoose.Types.ObjectId;
  referral?: mongoose.Types.ObjectId;
  agency?: mongoose.Types.ObjectId;
  /** Commission value in RWF. `netSystemFee` percentage by default. */
  amount: number;
  currency: string;
  /** The amount the percentage was applied to (booking.netSystemFee). */
  baseAmount: number;
  /** Percentage actually applied, so a later rate change cannot rewrite history. */
  rate: number;
  status: CommissionStatus;
  /** Set once the payment is verified and the money is genuinely owed. */
  earnedAt?: Date;
  paidAt?: Date;
  payout?: mongoose.Types.ObjectId;
  reversedAt?: Date;
  reversalReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const promoterCommissionSchema = new Schema<IPromoterCommission>(
  {
    promoter: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    booking: { type: Schema.Types.ObjectId, ref: 'Booking', required: true },
    referral: { type: Schema.Types.ObjectId, ref: 'Referral' },
    agency: { type: Schema.Types.ObjectId, ref: 'Agency' },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'RWF' },
    baseAmount: { type: Number, required: true, min: 0 },
    rate: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ['pending', 'earned', 'paid', 'reversed'], default: 'pending', index: true },
    earnedAt: { type: Date },
    paidAt: { type: Date },
    payout: { type: Schema.Types.ObjectId, ref: 'PromoterPayout' },
    reversedAt: { type: Date },
    reversalReason: { type: String },
  },
  { timestamps: true }
);

// One commission per booking — the idempotency guarantee.
promoterCommissionSchema.index({ booking: 1 }, { unique: true });
// Batch payouts select un-paid, earned commissions.
promoterCommissionSchema.index({ promoter: 1, status: 1, earnedAt: 1 });
promoterCommissionSchema.index({ payout: 1 });

export default mongoose.model<IPromoterCommission>('PromoterCommission', promoterCommissionSchema);
