import mongoose, { Schema, Document } from 'mongoose';
import type { DriverApprovalStatus } from '../utils/taxiStatus';

/**
 * A driver's onboarding application and review state. The account itself is a
 * normal `User` that gains the `driver` role when it starts onboarding; being
 * an approved driver (allowed to publish trips and accept requests) is decided
 * by this profile's `status`, never by the role alone.
 */
export interface IDriverProfile extends Document {
  user: mongoose.Types.ObjectId;
  status: DriverApprovalStatus;
  licenseNumber?: string;
  licenseExpiry?: Date;
  licenseDoc?: string;
  nationalIdNumber?: string;
  nationalIdDoc?: string;
  selfieDoc?: string;
  /** Mobile-money number driver earnings will be paid to. */
  payoutPhone?: string;
  payoutMethod?: 'mom' | 'airtel';
  /** Driver profile photo URL (from the document uploader). */
  photo?: string;
  /**
   * Driver-level online switch shown in the app bar of the driver home. Saved
   * on the server so it survives an app restart; offline means no requests.
   */
  isOnline: boolean;
  onlineSince?: Date;
  lastOnlineAt?: Date;
  submittedAt?: Date;
  reviewedBy?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  reviewNote?: string;
  rejectionReason?: string;
  ratingAvg: number;
  ratingCount: number;
  tripsCompleted: number;
  createdAt: Date;
  updatedAt: Date;
}

const driverProfileSchema = new Schema<IDriverProfile>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected', 'suspended'],
      default: 'pending',
      index: true,
    },
    licenseNumber: { type: String, trim: true },
    licenseExpiry: { type: Date },
    licenseDoc: { type: String },
    nationalIdNumber: { type: String, trim: true },
    nationalIdDoc: { type: String },
    selfieDoc: { type: String },
    payoutPhone: { type: String, trim: true },
    payoutMethod: { type: String, enum: ['mom', 'airtel'], default: 'mom' },
    photo: { type: String },
    isOnline: { type: Boolean, default: false },
    onlineSince: { type: Date },
    lastOnlineAt: { type: Date },
    submittedAt: { type: Date },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    reviewNote: { type: String },
    rejectionReason: { type: String },
    ratingAvg: { type: Number, default: 0, min: 0, max: 5 },
    ratingCount: { type: Number, default: 0, min: 0 },
    tripsCompleted: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

driverProfileSchema.index({ status: 1, submittedAt: 1 });

export default mongoose.model<IDriverProfile>('DriverProfile', driverProfileSchema);
