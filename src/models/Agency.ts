import mongoose, { Schema, Document } from 'mongoose';

export interface IWorkingHour {
  dayOfWeek: number;
  start: string;
  end: string;
}

export interface IBusLayout {
  enabled: boolean;
  rows: number;
  leftPerRow: number;
  rightPerRow: number;
}

export interface IAgency extends Document {
  name: string;
  email: string;
  phone: string;
  address: string;
  logo?: string;
  provinces: string[];
  workingHours: IWorkingHour[];
  accountNumber: string;
  accountType: 'mom' | 'airtel' | 'mpesa';
  accountName: string;
  status: 'active' | 'inactive';
  featured: boolean;
  /** Curated reputation display, maintained from the admin dashboard. */
  rating: number;
  reviewCount: number;
  /** Free-text note shown under the price in the booking agency picker. */
  priceNote: string;
  /** Onboard comfort tags (wifi, charging, water, …). Free-form keys so new
   *  amenities can be added from the UI without another migration. */
  amenities: string[];
  /** Draws a golden border around the agency on the public site. */
  highlighted: boolean;
  createdBy: mongoose.Types.ObjectId;
  busLayout?: IBusLayout;
  blockedDates: Date[];
  createdAt: Date;
  updatedAt: Date;
}

const agencySchema = new Schema<IAgency>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    phone: { type: String, required: true, trim: true },
    address: { type: String, trim: true },
    logo: { type: String },
    provinces: [{ type: String }],
    workingHours: [{
      dayOfWeek: { type: Number, required: true, min: 0, max: 6 },
      start: { type: String, required: true },
      end: { type: String, required: true },
    }],
    accountNumber: { type: String, required: true },
    accountType: { type: String, enum: ['mom', 'airtel', 'mpesa'], required: true },
    accountName: { type: String, required: true },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    featured: { type: Boolean, default: false },
    rating: { type: Number, default: 0, min: 0, max: 5 },
    reviewCount: { type: Number, default: 0, min: 0 },
    priceNote: { type: String, trim: true, default: '' },
    amenities: [{ type: String, trim: true }],
    highlighted: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    busLayout: {
      enabled: { type: Boolean, default: false },
      rows: { type: Number, default: 10 },
      leftPerRow: { type: Number, default: 2 },
      rightPerRow: { type: Number, default: 2 },
    },
    blockedDates: [{ type: Date }],
  },
  { timestamps: true }
);

agencySchema.index({ status: 1 });

export default mongoose.model<IAgency>('Agency', agencySchema);
