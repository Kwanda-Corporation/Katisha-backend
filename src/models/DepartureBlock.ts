import mongoose, { Schema, Document } from 'mongoose';

export interface IDepartureBlock extends Document {
  agency: mongoose.Types.ObjectId;
  route: mongoose.Types.ObjectId;
  travelDate: Date;
  travelTime: string;
  blockedBy: mongoose.Types.ObjectId;
  reason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const departureBlockSchema = new Schema<IDepartureBlock>(
  {
    agency: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    route: { type: Schema.Types.ObjectId, ref: 'Route', required: true },
    travelDate: { type: Date, required: true },
    travelTime: { type: String, required: true },
    blockedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String },
  },
  { timestamps: true }
);

departureBlockSchema.index({ agency: 1, route: 1, travelDate: 1, travelTime: 1 }, { unique: true });
departureBlockSchema.index({ agency: 1, travelDate: 1 });

export default mongoose.model<IDepartureBlock>('DepartureBlock', departureBlockSchema);
