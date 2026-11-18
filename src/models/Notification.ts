import mongoose, { Schema, Document } from 'mongoose';
import type { LocalizedText } from './Announcement';

export interface INotification extends Document {
  user: mongoose.Types.ObjectId;
  booking?: mongoose.Types.ObjectId;
  type: 'booking_created' | 'booking_confirmed' | 'booking_rejected' | 'booking_seen' | 'booking_ready' | 'booking_paid' | 'booking_closed' | 'agent_reminder' | 'payment_received' | 'ticket_uploaded' | 'announcement';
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
