import mongoose, { Schema, Document } from 'mongoose';
import { geoPointSchema, GeoPoint } from './taxiGeo';
import {
  TaxiActorRole,
  TaxiBookingStatus,
  TaxiPaymentStatus,
  TaxiTripType,
  VehicleOwnerType,
  VEHICLE_OWNER_TYPES,
  TAXI_BOOKING_STATUSES,
  TAXI_PAYMENT_STATUSES,
  TAXI_TRIP_TYPE_VALUES,
} from '../utils/taxiStatus';

export interface IBookingStatusHistoryEntry {
  status: TaxiBookingStatus;
  at: Date;
  /** User who made the change; null when the platform/system did. */
  by?: mongoose.Types.ObjectId | null;
  byRole: TaxiActorRole;
  reason?: string;
}

export interface IPaymentStatusHistoryEntry {
  status: TaxiPaymentStatus;
  at: Date;
  by?: mongoose.Types.ObjectId | null;
  byRole: TaxiActorRole;
  reason?: string;
  /** Amount tied to the event (paid amount, refunded amount, …) in RWF. */
  amount?: number;
}

export interface ITaxiPlace {
  name?: string;
  point: GeoPoint;
}

/** Frozen fare breakdown for one booking, in RWF. */
export interface ITaxiFareBreakdown {
  unitPrice: number;
  privatePrice?: number;
  passengers: number;
  rideFare: number;
  /** Amount the passenger pays (= rideFare; no extra fee is added on top). */
  total: number;
  currency: 'RWF';
  commissionRatePct: number;
  commission: number;
  /** Driver's earning after commission. */
  driverNet: number;
}

export interface ITaxiBookingDetour {
  extraMeters: number;
  extraSeconds: number;
}

export interface ITaxiBookingEta {
  /** Minutes for the car to reach the pickup point (live bookings). */
  pickupMinutes?: number;
  /** Minutes from pickup to the passenger's destination. */
  tripMinutes?: number;
  arrivalAt?: Date;
}

export interface ITaxiBookingTimeline {
  acceptedAt?: Date;
  arrivedAt?: Date;
  pickedUpAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  cancelledAt?: Date;
}

export interface ITaxiBookingCancellation {
  by?: mongoose.Types.ObjectId | null;
  byRole: TaxiActorRole;
  reason?: string;
  at: Date;
}

export interface ITaxiBookingRating {
  stars: number;
  comment?: string;
  at: Date;
}

/**
 * One passenger's booking on a `TaxiTrip` (a seat or the whole car).
 *
 * Status vs payment: `status` is the ride lifecycle, `paymentStatus` is the
 * money lifecycle. They change independently and each has its own append-only
 * history recording who made the change, in which role, and when.
 *
 * `holdReleased` is an internal idempotency flag: it flips to true exactly once
 * when the seats held by this booking are given back to the trip, so a
 * rejection, timeout and cancellation racing each other can never release the
 * same seats twice.
 */
export interface ITaxiBooking extends Document {
  referenceCode: string;
  passenger: mongoose.Types.ObjectId;
  trip: mongoose.Types.ObjectId;
  driver: mongoose.Types.ObjectId;
  vehicle: mongoose.Types.ObjectId;
  ownerType: VehicleOwnerType;
  owner: mongoose.Types.ObjectId;

  tripType: TaxiTripType;
  pickup: ITaxiPlace;
  destination: ITaxiPlace;
  /** Number of seats this booking occupies on the trip. */
  passengers: number;

  /** Departure time for scheduled trips; undefined for live (on-the-way) bookings. */
  scheduledPickupAt?: Date;
  requestedAt: Date;
  /** Answer deadline for the driver (60 s live, 2 h scheduled by default). */
  respondBy: Date;

  status: TaxiBookingStatus;
  statusHistory: IBookingStatusHistoryEntry[];
  paymentStatus: TaxiPaymentStatus;
  paymentHistory: IPaymentStatusHistoryEntry[];

  fare: ITaxiFareBreakdown;
  detour?: ITaxiBookingDetour;
  eta?: ITaxiBookingEta;

  timeline: ITaxiBookingTimeline;
  /** When the rider was notified that the driver arrived (sent exactly once). */
  arrivedNotifiedAt?: Date;
  /** When the driver confirmed and started heading to the pickup. */
  enRouteAt?: Date;
  cancellation?: ITaxiBookingCancellation;
  rating?: ITaxiBookingRating;

  holdReleased: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const placeSchema = new Schema<ITaxiPlace>(
  {
    name: { type: String, trim: true },
    point: { type: geoPointSchema, required: true },
  },
  { _id: false },
);

const statusHistorySchema = new Schema<IBookingStatusHistoryEntry>(
  {
    status: { type: String, enum: TAXI_BOOKING_STATUSES, required: true },
    at: { type: Date, required: true, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byRole: { type: String, enum: ['passenger', 'driver', 'system', 'admin'], required: true },
    reason: { type: String },
  },
  { _id: false },
);

const paymentHistorySchema = new Schema<IPaymentStatusHistoryEntry>(
  {
    status: { type: String, enum: TAXI_PAYMENT_STATUSES, required: true },
    at: { type: Date, required: true, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byRole: { type: String, enum: ['passenger', 'driver', 'system', 'admin'], required: true },
    reason: { type: String },
    amount: { type: Number, min: 0 },
  },
  { _id: false },
);

const taxiBookingSchema = new Schema<ITaxiBooking>(
  {
    referenceCode: { type: String, required: true, unique: true },
    passenger: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    trip: { type: Schema.Types.ObjectId, ref: 'TaxiTrip', required: true },
    driver: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    vehicle: { type: Schema.Types.ObjectId, ref: 'Vehicle', required: true },
    ownerType: { type: String, enum: VEHICLE_OWNER_TYPES, default: 'driver', required: true },
    owner: { type: Schema.Types.ObjectId, required: true },

    tripType: { type: String, enum: TAXI_TRIP_TYPE_VALUES, required: true },
    pickup: { type: placeSchema, required: true },
    destination: { type: placeSchema, required: true },
    passengers: { type: Number, required: true, min: 1 },

    scheduledPickupAt: { type: Date },
    requestedAt: { type: Date, required: true, default: Date.now },
    respondBy: { type: Date, required: true },

    status: {
      type: String,
      enum: TAXI_BOOKING_STATUSES,
      default: 'pending',
      required: true,
    },
    statusHistory: { type: [statusHistorySchema], default: [] },
    paymentStatus: {
      type: String,
      enum: TAXI_PAYMENT_STATUSES,
      default: 'pending',
      required: true,
    },
    paymentHistory: { type: [paymentHistorySchema], default: [] },

    fare: {
      unitPrice: { type: Number, required: true, min: 0 },
      privatePrice: { type: Number, min: 0 },
      passengers: { type: Number, required: true, min: 1 },
      rideFare: { type: Number, required: true, min: 0 },
      total: { type: Number, required: true, min: 0 },
      currency: { type: String, enum: ['RWF'], default: 'RWF' },
      commissionRatePct: { type: Number, required: true, min: 0, max: 100 },
      commission: { type: Number, required: true, min: 0 },
      driverNet: { type: Number, required: true, min: 0 },
    },
    detour: {
      extraMeters: { type: Number, min: 0 },
      extraSeconds: { type: Number, min: 0 },
    },
    eta: {
      pickupMinutes: { type: Number, min: 0 },
      tripMinutes: { type: Number, min: 0 },
      arrivalAt: { type: Date },
    },

    timeline: {
      acceptedAt: { type: Date },
      arrivedAt: { type: Date },
      pickedUpAt: { type: Date },
      startedAt: { type: Date },
      completedAt: { type: Date },
      cancelledAt: { type: Date },
    },
    arrivedNotifiedAt: { type: Date },
    enRouteAt: { type: Date },
    cancellation: {
      by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      byRole: { type: String, enum: ['passenger', 'driver', 'system', 'admin'] },
      reason: { type: String },
      at: { type: Date },
    },
    rating: {
      stars: { type: Number, min: 1, max: 5 },
      comment: { type: String, trim: true, maxlength: 500 },
      at: { type: Date },
    },

    holdReleased: { type: Boolean, default: false },
  },
  { timestamps: true },
);

taxiBookingSchema.index({ passenger: 1, createdAt: -1 });
taxiBookingSchema.index({ driver: 1, createdAt: -1 });
taxiBookingSchema.index({ trip: 1, status: 1 });
// Sweeper: unanswered pending requests past their deadline.
taxiBookingSchema.index({ status: 1, respondBy: 1 });
taxiBookingSchema.index({ paymentStatus: 1 });

export default mongoose.model<ITaxiBooking>('TaxiBooking', taxiBookingSchema);
