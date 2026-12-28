import mongoose, { Schema, Document } from 'mongoose';
import { geoLineStringSchema, geoPointSchema, GeoLineString, GeoPoint } from './taxiGeo';
import {
  TAXI_LIVE_TRIP_STATUSES,
  TAXI_TRIP_STATUSES,
  TAXI_TRIP_TYPE_VALUES,
  TaxiTripStatus,
  TaxiTripType,
  VehicleOwnerType,
  VEHICLE_OWNER_TYPES,
} from '../utils/taxiStatus';

export interface ITripStop {
  name?: string;
  point: GeoPoint;
}

/** The road route the trip follows, as returned by the routing provider. */
export interface ITripRoute {
  originName: string;
  destinationName: string;
  origin: GeoPoint;
  destination: GeoPoint;
  /** Optional intermediate pickup/drop-off stops the driver declared. */
  stops: ITripStop[];
  /** Road geometry used to work out whether the car has passed a pickup. */
  geometry: GeoLineString;
  distanceMeters: number;
  durationSeconds: number;
}

/**
 * A journey published by a driver (scheduled, or a car already on the road).
 *
 * Seat integrity: `seatsAvailable` is the single source of truth for free
 * seats and is only ever changed by the atomic guarded updates in
 * `services/TaxiSeatService.ts`. Two passengers can never be sold the same
 * seat because the hold query requires `seatsAvailable >= passengers`.
 */
export interface ITaxiTrip extends Document {
  driver: mongoose.Types.ObjectId;
  vehicle: mongoose.Types.ObjectId;
  /** Owner snapshot of the vehicle: driver now, company later. */
  ownerType: VehicleOwnerType;
  owner: mongoose.Types.ObjectId;
  route: ITripRoute;
  departureAt: Date;
  tripType: TaxiTripType;
  seatsTotal: number;
  seatsAvailable: number;
  /** Price per seat for shared trips. */
  pricePerSeat: number;
  /** Whole-vehicle price for private trips. */
  privatePrice?: number;
  currency: 'RWF';
  status: TaxiTripStatus;
  /** Driver's "accepting requests" switch; false pauses new requests. */
  acceptingRequests: boolean;
  /* ---- live tracking (driver app reports these while online) ---- */
  location?: GeoPoint;
  locationUpdatedAt?: Date;
  heading?: number;
  speedKmh?: number;
  startedAt?: Date;
  completedAt?: Date;
  /* ---- cancellation / breakdown ---- */
  cancelledBy?: mongoose.Types.ObjectId;
  cancelledByRole?: string;
  cancelledAt?: Date;
  cancelReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const tripStopSchema = new Schema<ITripStop>(
  {
    name: { type: String, trim: true },
    point: { type: geoPointSchema, required: true },
  },
  { _id: false },
);

const tripRouteSchema = new Schema<ITripRoute>(
  {
    originName: { type: String, required: true, trim: true },
    destinationName: { type: String, required: true, trim: true },
    origin: { type: geoPointSchema, required: true },
    destination: { type: geoPointSchema, required: true },
    stops: { type: [tripStopSchema], default: [] },
    geometry: { type: geoLineStringSchema, required: true },
    distanceMeters: { type: Number, required: true, min: 0 },
    durationSeconds: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const taxiTripSchema = new Schema<ITaxiTrip>(
  {
    driver: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    vehicle: { type: Schema.Types.ObjectId, ref: 'Vehicle', required: true },
    ownerType: { type: String, enum: VEHICLE_OWNER_TYPES, default: 'driver', required: true },
    owner: { type: Schema.Types.ObjectId, required: true },
    route: { type: tripRouteSchema, required: true },
    departureAt: { type: Date, required: true },
    tripType: { type: String, enum: TAXI_TRIP_TYPE_VALUES, required: true },
    seatsTotal: { type: Number, required: true, min: 1 },
    seatsAvailable: { type: Number, required: true, min: 0 },
    pricePerSeat: { type: Number, required: true, min: 0 },
    privatePrice: { type: Number, min: 0 },
    currency: { type: String, enum: ['RWF'], default: 'RWF' },
    status: {
      type: String,
      enum: TAXI_TRIP_STATUSES,
      default: 'scheduled',
      required: true,
    },
    acceptingRequests: { type: Boolean, default: true },
    location: { type: geoPointSchema },
    locationUpdatedAt: { type: Date },
    heading: { type: Number, min: 0, max: 360 },
    speedKmh: { type: Number, min: 0 },
    startedAt: { type: Date },
    completedAt: { type: Date },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
    cancelledByRole: { type: String },
    cancelledAt: { type: Date },
    cancelReason: { type: String, trim: true },
  },
  { timestamps: true },
);

// Live booking candidate lookup: shared, live, accepting, enough seats.
taxiTripSchema.index({ status: 1, tripType: 1, acceptingRequests: 1, departureAt: 1 });
// Driver's own trips.
taxiTripSchema.index({ driver: 1, departureAt: -1 });
// Route-proximity prefilter for "cars heading your way".
taxiTripSchema.index({ 'route.geometry': '2dsphere' });
taxiTripSchema.index({ location: '2dsphere' });

taxiTripSchema.pre('validate', function (next) {
  if (this.seatsAvailable > this.seatsTotal) {
    return next(new Error('seatsAvailable cannot exceed seatsTotal'));
  }
  next();
});

export function isLiveTrip(status: TaxiTripStatus): boolean {
  return TAXI_LIVE_TRIP_STATUSES.includes(status);
}

export default mongoose.model<ITaxiTrip>('TaxiTrip', taxiTripSchema);
