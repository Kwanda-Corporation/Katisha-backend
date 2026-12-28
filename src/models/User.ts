import mongoose, { Schema, Document } from 'mongoose';

export interface IUser extends Document {
  email?: string;
  username: string;
  password: string;
  name: string;
  phone: string;
  role: 'user' | 'agency_admin' | 'agent' | 'system_admin' | 'pickup_agent' | 'promoter' | 'driver';
  /**
   * Every role granted to this account. `role` remains the legacy single-value
   * field and is kept in sync as the "primary" role so existing queries,
   * filters and admin UIs keep working. Authorization reads this array.
   */
  roles: ('user' | 'agency_admin' | 'agent' | 'system_admin' | 'pickup_agent' | 'promoter' | 'driver')[];
  language: string;
  isActive: boolean;
  refreshToken?: string;
  passwordChangedAt?: Date;
  resetPasswordToken?: string;
  resetPasswordExpires?: Date;
  setupToken?: string;
  setupTokenExpires?: Date;
  agency?: mongoose.Types.ObjectId;
  assignedRoutes: mongoose.Types.ObjectId[];
  loyaltyPoints: number;
  freeTickets: number;
  bookingCount: number;
  /**
   * Firebase Cloud Messaging registration tokens for this account's devices.
   * A user can be signed in on several phones/tablets, and a stale token must
   * not take the others down with it, so tokens are stored individually and
   * pruned when FCM reports them as unregistered.
   */
  deviceTokens: {
    token: string;
    platform: 'android' | 'ios' | 'web';
    updatedAt: Date;
  }[];
  failedLoginAttempts: number;
  lockedUntil?: Date;
  /* ---- Promoter program ---- */
  /** Short, human-typable attribution code shared by the promoter. */
  promoterCode?: string;
  /** 'active' once the promoter has been approved; promoters apply themselves. */
  promoterStatus: 'none' | 'pending' | 'active' | 'suspended';
  /** Mobile-money number commissions are paid to. Defaults to the account phone. */
  promoterPayoutPhone?: string;
  promoterTermsAcceptedAt?: Date;
  promoterSuspendedReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

export const USER_ROLES = [
  'user',
  'agency_admin',
  'agent',
  'system_admin',
  'pickup_agent',
  'promoter',
  // Independent taxi drivers (onboarding + approval live on DriverProfile).
  'driver',
] as const;

export type UserRole = (typeof USER_ROLES)[number];


const userSchema = new Schema<IUser>(
  {
    email: { type: String, lowercase: true, trim: true },
    username: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true, default: '' },
    role: { type: String, enum: USER_ROLES, default: 'user' },
    roles: { type: [String], enum: USER_ROLES, default: ['user'] },
    language: { type: String, enum: ['en', 'kin', 'fr', 'sw'], default: 'en' },
    isActive: { type: Boolean, default: true },
    refreshToken: { type: String },
    /**
     * When the password last changed. Access tokens issued before this instant
     * are rejected, so a password change really ends every existing session
     * instead of leaving stolen access tokens alive for their full 24h life.
     */
    passwordChangedAt: { type: Date },
    resetPasswordToken: { type: String },
    resetPasswordExpires: { type: Date },
    setupToken: { type: String },
    setupTokenExpires: { type: Date },
    agency: { type: Schema.Types.ObjectId, ref: 'Agency' },
    assignedRoutes: [{ type: Schema.Types.ObjectId, ref: 'Route' }],
    loyaltyPoints: { type: Number, default: 0 },
    freeTickets: { type: Number, default: 0 },
    bookingCount: { type: Number, default: 0 },
    deviceTokens: [
      {
        _id: false,
        token: { type: String, required: true },
        platform: { type: String, enum: ['android', 'ios', 'web'], default: 'android' },
        updatedAt: { type: Date, default: Date.now },
      },
    ],
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date },
    promoterCode: { type: String, trim: true, uppercase: true },
    promoterStatus: { type: String, enum: ['none', 'pending', 'active', 'suspended'], default: 'none' },
    promoterPayoutPhone: { type: String, trim: true },
    promoterTermsAcceptedAt: { type: Date },
    promoterSuspendedReason: { type: String },
  },
  { timestamps: true }
);

userSchema.index({ email: 1 });
userSchema.index({ phone: 1 });
userSchema.index({ role: 1 });
userSchema.index({ roles: 1 });
userSchema.index({ promoterCode: 1 }, { sparse: true, unique: true });
// Device-token lookups (push fan-out) and de-duplication.
userSchema.index({ 'deviceTokens.token': 1 });

/**
 * Keep `roles` consistent with the legacy `role` field, and guarantee the
 * primary role is always present in the array.
 */
userSchema.pre('validate', function (next) {
  if (!Array.isArray(this.roles) || this.roles.length === 0) {
    this.roles = this.role ? [this.role] : ['user'];
  }
  if (this.role && !this.roles.includes(this.role)) {
    this.roles.push(this.role);
  }
  // A promoter account is always at least a plain 'user' as well.
  if (this.roles.includes('promoter') && !this.roles.includes('user')) {
    this.roles.push('user');
  }
  next();
});

/**
 * Defence in depth for the promoter payout number. Endpoints already use
 * `.select()` exclusions, but without a transform any future `res.json(user)`
 * would leak secrets and the payout number.
 */
const PRIVATE_FIELDS = [
  'password',
    'refreshToken',
    'passwordChangedAt',
    'resetPasswordToken',
    'resetPasswordExpires',
  'setupToken',
  'setupTokenExpires',
  'promoterPayoutPhone',
  'deviceTokens',
  '__v',
] as const;

userSchema.set('toJSON', {
  virtuals: true,
  transform(_doc, ret: Record<string, any>) {
    for (const field of PRIVATE_FIELDS) delete ret[field];
    return ret;
  },
});

export default mongoose.model<IUser>('User', userSchema);
