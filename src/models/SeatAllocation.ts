import mongoose, { Schema, Document } from 'mongoose';

/**
 * Per-trip seat inventory. One row per *non-available* seat — an absent row
 * means the seat is available, which keeps the collection small and makes a
 * layout change cheap (there is nothing to backfill).
 *
 * The unique `(trip, seatNumber)` index is the hard guarantee that a seat can
 * never be double-booked, even if two requests race past the application-level
 * check.
 */
export type SeatAllocationStatus =
  | 'booked_online'
  | 'booked_manual'
  | 'blocked'
  | 'held';

export interface ISeatAllocation extends Document {
  trip: mongoose.Types.ObjectId;
  seatNumber: string;
  status: SeatAllocationStatus;
  /** Set for online bookings once the booking document exists. */
  booking?: mongoose.Types.ObjectId;
  passengerName?: string;
  passengerPhone?: string;
  note?: string;
  paymentMethod?: 'cash' | 'mom' | 'airtel' | 'mpesa' | 'online';
  /** Anonymous checkout session id that owns a short-lived hold. */
  heldBy?: string;
  holdExpiresAt?: Date;
  createdBy?: mongoose.Types.ObjectId;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const seatAllocationSchema = new Schema<ISeatAllocation>(
  {
    trip: { type: Schema.Types.ObjectId, ref: 'Trip', required: true, index: true },
    seatNumber: { type: String, required: true },
    status: {
      type: String,
      enum: ['booked_online', 'booked_manual', 'blocked', 'held'],
      required: true,
    },
    booking: { type: Schema.Types.ObjectId, ref: 'Booking' },
    passengerName: { type: String, trim: true },
    passengerPhone: { type: String, trim: true },
    note: { type: String, trim: true },
    paymentMethod: { type: String, enum: ['cash', 'mom', 'airtel', 'mpesa', 'online'] },
    heldBy: { type: String },
    holdExpiresAt: { type: Date },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

seatAllocationSchema.index({ trip: 1, seatNumber: 1 }, { unique: true });
seatAllocationSchema.index({ trip: 1, status: 1 });
// Supports the hold-expiry sweeper.
seatAllocationSchema.index({ status: 1, holdExpiresAt: 1 });

export default mongoose.model<ISeatAllocation>('SeatAllocation', seatAllocationSchema);
