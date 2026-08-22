import mongoose, { Schema, Document } from 'mongoose';

export type RouteType = 'east_africa' | 'intercity';

export interface IRoute extends Document {
  agency: mongoose.Types.ObjectId;
  type: RouteType;
  origin: string;
  destination: string;
  via?: string;
  price: number;
  provinces: string[];
  countries?: string[];
  status: 'active' | 'inactive';
  estimatedDuration?: string;
  departureTimes?: string[];
  createdAt: Date;
  updatedAt: Date;
}

const routeSchema = new Schema<IRoute>(
  {
    agency: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    type: { type: String, enum: ['east_africa', 'intercity'], required: true },
    origin: { type: String, required: true, trim: true },
    destination: { type: String, required: true, trim: true },
    via: { type: String, trim: true },
    price: { type: Number, required: true, min: 0 },
    provinces: [{ type: String }],
    countries: [{ type: String }],
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    estimatedDuration: { type: String },
    departureTimes: [{ type: String }],
  },
  { timestamps: true }
);

routeSchema.index({ agency: 1, status: 1 });
routeSchema.index({ origin: 1, destination: 1 });
routeSchema.index({ type: 1 });

export default mongoose.model<IRoute>('Route', routeSchema);
