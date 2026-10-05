import mongoose, { Schema, Document } from 'mongoose';

export interface IPromoterLinkClick extends Document {
  promoter: mongoose.Types.ObjectId;
  code: string;
  ip?: string;
  userAgent?: string;
  createdAt: Date;
}

const promoterLinkClickSchema = new Schema<IPromoterLinkClick>(
  {
    promoter: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    code: { type: String, required: true, trim: true, uppercase: true },
    ip: { type: String },
    userAgent: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

promoterLinkClickSchema.index({ promoter: 1, createdAt: -1 });

export default mongoose.model<IPromoterLinkClick>('PromoterLinkClick', promoterLinkClickSchema);
