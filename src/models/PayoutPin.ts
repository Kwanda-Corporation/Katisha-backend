import mongoose, { Schema, Document } from 'mongoose';

/**
 * The payout PIN, stored encrypted (AES-256-GCM) rather than in plaintext env.
 * A single row is kept under the fixed `key` so setting the PIN upserts instead
 * of accumulating copies.
 */
export interface IPayoutPin extends Document {
  key: string;
  /** Opaque `iv:tag:ciphertext` payload produced by utils/secretCrypto. */
  encryptedPin: string;
  setBy?: mongoose.Types.ObjectId;
  setByLabel?: string;
  lastSetAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export const PAYOUT_PIN_KEY = 'payout_pin';

const payoutPinSchema = new Schema<IPayoutPin>(
  {
    key: { type: String, required: true, unique: true, default: PAYOUT_PIN_KEY },
    encryptedPin: { type: String, required: true },
    setBy: { type: Schema.Types.ObjectId, ref: 'User' },
    setByLabel: { type: String },
    lastSetAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

export default mongoose.model<IPayoutPin>('PayoutPin', payoutPinSchema);
