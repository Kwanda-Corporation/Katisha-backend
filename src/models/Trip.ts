import mongoose, { Schema, Document } from 'mongoose';

/**
 * A Trip is one concrete departure: a route + agency + date + time + the bus
 * layout assigned to it + the fare. Seat allocations hang off a trip.
 *
 * Trips are the join point between the legacy booking model (which stores
 * route/agency/date/time directly) and the new seat inventory. `resolveTrip`
 * in SeatService creates one on demand, so the passenger flow keeps working
 * without a migration.
 *
 * `seatVersion` is bumped on every seat change and returned by the seat map
 * endpoint so polling clients can tell whether their snapshot is stale.
 */
export interface ITrip extends Document {
  agency: mongoose.Types.ObjectId;
  route: mongoose.Types.ObjectId;
  travelDate: Date;
  travelTime: string;
  price: number;
  busLayout: mongoose.Types.ObjectId;
  totalSeats: number;
  status: 'scheduled' | 'cancelled' | 'departed';
  seatVersion: number;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const tripSchema = new Schema<ITrip>(
  {
    agency: { type: Schema.Types.ObjectId, ref: 'Agency', required: true },
    route: { type: Schema.Types.ObjectId, ref: 'Route', required: true },
    travelDate: { type: Date, required: true },
    travelTime: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    busLayout: { type: Schema.Types.ObjectId, ref: 'BusLayout', required: true },
    totalSeats: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['scheduled', 'cancelled', 'departed'], default: 'scheduled' },
    seatVersion: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true },
);

// One trip per route + date + time + agency. `resolveTrip` relies on this to
// stay idempotent under concurrent first-time requests.
tripSchema.index({ agency: 1, route: 1, travelDate: 1, travelTime: 1 }, { unique: true });
tripSchema.index({ agency: 1, status: 1 });
tripSchema.index({ travelDate: 1 });

export default mongoose.model<ITrip>('Trip', tripSchema);
