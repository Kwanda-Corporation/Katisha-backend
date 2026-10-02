import mongoose, { Schema, Document } from 'mongoose';

export interface IUser extends Document {
  email?: string;
  username: string;
  password: string;
  name: string;
  phone: string;
  role: 'user' | 'agency_admin' | 'agent' | 'system_admin' | 'pickup_agent' | 'promoter';
  language: string;
  isActive: boolean;
  refreshToken?: string;
  resetPasswordToken?: string;
  resetPasswordExpires?: Date;
  setupToken?: string;
  setupTokenExpires?: Date;
  agency?: mongoose.Types.ObjectId;
  assignedRoutes: mongoose.Types.ObjectId[];
  loyaltyPoints: number;
  freeTickets: number;
  bookingCount: number;
  failedLoginAttempts: number;
  lockedUntil?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    email: { type: String, lowercase: true, trim: true },
    username: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true, default: '' },
    role: { type: String, enum: ['user', 'agency_admin', 'agent', 'system_admin', 'pickup_agent', 'promoter'], default: 'user' },
    language: { type: String, enum: ['en', 'kin', 'fr', 'sw'], default: 'en' },
    isActive: { type: Boolean, default: true },
    refreshToken: { type: String },
    resetPasswordToken: { type: String },
    resetPasswordExpires: { type: Date },
    setupToken: { type: String },
    setupTokenExpires: { type: Date },
    agency: { type: Schema.Types.ObjectId, ref: 'Agency' },
    assignedRoutes: [{ type: Schema.Types.ObjectId, ref: 'Route' }],
    loyaltyPoints: { type: Number, default: 0 },
    freeTickets: { type: Number, default: 0 },
    bookingCount: { type: Number, default: 0 },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date },
  },
  { timestamps: true }
);

userSchema.index({ email: 1 });
userSchema.index({ phone: 1 });
userSchema.index({ role: 1 });

export default mongoose.model<IUser>('User', userSchema);
