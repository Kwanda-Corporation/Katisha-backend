import { Types } from 'mongoose';
import Notification, { NotificationType } from '../models/Notification';
import { emitToUser } from './SocketService';

export interface TaxiNotifyInput {
  userId: string | Types.ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  taxiBooking?: string | Types.ObjectId;
  trip?: string | Types.ObjectId;
  /** Extra data delivered with the real-time event (ids the app needs). */
  data?: Record<string, any>;
}

/**
 * One entry point for taxi notifications: stores the in-app notification and
 * emits the matching real-time event (which also mirrors to FCM push through
 * `emitToUser` -> `pushForUserEvent`).
 */
export async function notifyTaxiUser(input: TaxiNotifyInput): Promise<void> {
  const userId = String(input.userId);
  try {
    await Notification.create({
      user: input.userId,
      type: input.type,
      title: input.title,
      message: input.message,
      ...(input.taxiBooking ? { taxiBooking: input.taxiBooking } : {}),
      ...(input.trip ? { trip: input.trip } : {}),
      metadata: input.data,
    });
  } catch (err) {
    console.warn('[taxi-notify] could not store notification:', (err as Error).message);
  }

  try {
    emitToUser(userId, input.type, {
      title: input.title,
      message: input.message,
      ...(input.taxiBooking ? { bookingId: String(input.taxiBooking) } : {}),
      ...(input.trip ? { tripId: String(input.trip) } : {}),
      ...(input.data ?? {}),
    });
  } catch (err) {
    console.warn('[taxi-notify] could not emit real-time event:', (err as Error).message);
  }
}
