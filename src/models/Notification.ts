import mongoose, { Schema, Document } from 'mongoose';
import type { LocalizedText } from './Announcement';

export type NotificationType =
  | 'booking_created'
  | 'booking_confirmed'
  | 'booking_rejected'
  | 'booking_seen'
  | 'booking_ready'
  | 'booking_paid'
  | 'booking_closed'
  | 'agent_reminder'
  | 'payment_received'
  | 'ticket_uploaded'
  | 'announcement'
  /* Taxi: driver onboarding */
  | 'taxi_driver_approved'
  | 'taxi_driver_rejected'
  | 'taxi_vehicle_approved'
  | 'taxi_vehicle_rejected'
  /* Taxi: booking lifecycle */
  | 'taxi_request'
  | 'taxi_request_accepted'
  | 'taxi_request_rejected'
  | 'taxi_request_expired'
  | 'taxi_request_withdrawn'
  | 'taxi_driver_en_route'
  | 'taxi_driver_arrived'
  | 'taxi_passenger_onboard'
  | 'taxi_trip_started'
  | 'taxi_trip_completed'
  | 'taxi_trip_cancelled'
  | 'taxi_passenger_no_show'
  /* Taxi: money */
  | 'taxi_payment_received'
  | 'taxi_payment_failed'
  | 'taxi_refund';

export interface INotification extends Document {
  user: mongoose.Types.ObjectId;
  booking?: mongoose.Types.ObjectId;
  taxiBooking?: mongoose.Types.ObjectId;
  trip?: mongoose.Types.ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  /** Announcement text in every supported language; the API resolves the copy for the reader. */
  titles?: LocalizedText;
  messages?: LocalizedText;
  isRead: boolean;
  targetRole?: string;
  metadata?: Record<string, any>;
  createdAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    booking: { type: Schema.Types.ObjectId, ref: 'Booking' },
    taxiBooking: { type: Schema.Types.ObjectId, ref: 'TaxiBooking' },
    trip: { type: Schema.Types.ObjectId, ref: 'TaxiTrip' },
    type: { type: String, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    titles: { en: String, kin: String, sw: String, fr: String },
    messages: { en: String, kin: String, sw: String, fr: String },
    isRead: { type: Boolean, default: false },
    targetRole: { type: String },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

notificationSchema.index({ user: 1, isRead: 1 });
notificationSchema.index({ createdAt: -1 });

export default mongoose.model<INotification>('Notification', notificationSchema);
