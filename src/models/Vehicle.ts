import mongoose, { Schema, Document } from 'mongoose';
import type { CarType, VehicleOwnerType, VehicleStatus } from '../utils/taxiStatus';
import { CAR_TYPES, VEHICLE_OWNER_TYPES, VEHICLE_STATUSES } from '../utils/taxiStatus';

/**
 * A taxi vehicle. `ownerType` + `owner` are polymorphic on purpose: today the
 * owner is always `driver` (the User who registered it); when the company
 * section is built, a company-owned car just uses `ownerType: 'company'` and
 * points at the company document — no migration of existing cars needed.
 *
 * The driver currently assigned to the car lives on the trip (`TaxiTrip.driver`),
 * so a company can later assign any approved driver to any of its cars.
 */
export interface IVehicleDocuments {
  registration?: string;
  insurance?: string;
  inspection?: string;
  insuranceExpiry?: Date;
  inspectionExpiry?: Date;
}

export interface IVehicle extends Document {
  ownerType: VehicleOwnerType;
  owner: mongoose.Types.ObjectId;
  make: string;
  /** Model name, e.g. "RAV4". Named `modelName` because `model` is a Mongoose Document method. */
  modelName: string;
  year?: number;
  color?: string;
  plateNumber: string;
  /** Total passenger seats in the car (driver excluded). */
  seats: number;
  carType: CarType;
  photo?: string;
  photos?: string[];
  documents: IVehicleDocuments;
  status: VehicleStatus;
  reviewedBy?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  reviewNote?: string;
  rejectionReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const vehicleSchema = new Schema<IVehicle>(
  {
    ownerType: { type: String, enum: VEHICLE_OWNER_TYPES, default: 'driver', required: true },
    owner: { type: Schema.Types.ObjectId, required: true },
    make: { type: String, required: true, trim: true },
    modelName: { type: String, required: true, trim: true },
    year: { type: Number, min: 1980, max: 2100 },
    color: { type: String, trim: true },
    plateNumber: { type: String, required: true, trim: true, uppercase: true },
    seats: { type: Number, required: true, min: 1, max: 30 },
    carType: { type: String, enum: CAR_TYPES, default: 'economy' },
    photo: { type: String },
    photos: [{ type: String }],
    documents: {
      registration: { type: String },
      insurance: { type: String },
      inspection: { type: String },
      insuranceExpiry: { type: Date },
      inspectionExpiry: { type: Date },
    },
    status: { type: String, enum: VEHICLE_STATUSES, default: 'pending', index: true },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    reviewNote: { type: String },
    rejectionReason: { type: String },
  },
  { timestamps: true },
);

// One active registration per plate, regardless of owner.
vehicleSchema.index({ plateNumber: 1 }, { unique: true });
// Owner lookups: a driver's garage now, a company's fleet later.
vehicleSchema.index({ ownerType: 1, owner: 1, createdAt: -1 });
vehicleSchema.index({ status: 1, owner: 1 });

export default mongoose.model<IVehicle>('Vehicle', vehicleSchema);
