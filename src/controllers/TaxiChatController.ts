import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import TaxiBooking from '../models/TaxiBooking';
import TaxiMessage from '../models/TaxiMessage';
import User from '../models/User';
import { emitToUser } from '../services/SocketService';

/**
 * Taxi chat between the passenger and the driver of one booking.
 *
 * Readable from the moment the driver accepts (confirmed) and after the trip
 * (history); writable while the ride is active (confirmed -> in progress).
 * `clientId` makes retried sends idempotent.
 */

const CHAT_OPEN_STATUSES = ['confirmed', 'driver_arrived', 'passenger_onboard', 'in_progress'];
const CHAT_READABLE_STATUSES = [...CHAT_OPEN_STATUSES, 'completed'];

function serializeMessage(m: any, userId: string) {
  return {
    id: String(m._id),
    bookingId: String(m.booking),
    senderId: String(m.sender),
    senderRole: m.senderRole,
    text: m.text,
    clientId: m.clientId ?? null,
    readAt: m.readAt ?? null,
    createdAt: m.createdAt,
    mine: String(m.sender) === userId,
  };
}

async function loadParticipantBooking(req: AuthRequest, res: Response): Promise<any | null> {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    sendError(res, 'Booking not found', 404);
    return null;
  }
  const booking = await TaxiBooking.findById(id);
  if (!booking) {
    sendError(res, 'Booking not found', 404);
    return null;
  }
  const userId = req.user!.userId;
  if (String(booking.passenger) !== userId && String(booking.driver) !== userId) {
    sendError(res, 'Booking not found', 404);
    return null;
  }
  return booking;
}

/** GET /api/taxi/bookings/:id/messages — chat history + unread count. */
export async function listTaxiMessages(req: AuthRequest, res: Response) {
  try {
    const booking = await loadParticipantBooking(req, res);
    if (!booking) return;
    if (!CHAT_READABLE_STATUSES.includes(booking.status)) {
      return sendError(res, 'Chat is available once the driver accepts the ride', 403);
    }
    const userId = req.user!.userId;
    const myRole = String(booking.driver) === userId ? 'driver' : 'passenger';
    const otherRole = myRole === 'driver' ? 'passenger' : 'driver';

    const [messages, unread] = await Promise.all([
      TaxiMessage.find({ booking: booking._id }).sort({ createdAt: 1 }).limit(500),
      TaxiMessage.countDocuments({ booking: booking._id, senderRole: otherRole, readAt: null }),
    ]);

    return sendSuccess(res, {
      messages: messages.map((m) => serializeMessage(m, userId)),
      unread,
      chatOpen: CHAT_OPEN_STATUSES.includes(booking.status),
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** POST /api/taxi/bookings/:id/messages — send { text, clientId? }. */
export async function sendTaxiMessage(req: AuthRequest, res: Response) {
  try {
    const booking = await loadParticipantBooking(req, res);
    if (!booking) return;
    if (!CHAT_OPEN_STATUSES.includes(booking.status)) {
      return sendError(res, 'Chat is closed for this trip', 409);
    }
    const text = String(req.body?.text ?? '').trim();
    if (!text) return sendError(res, 'Message text is required');
    if (text.length > 1000) return sendError(res, 'Message is too long', 400);
    const clientId =
      typeof req.body?.clientId === 'string' && req.body.clientId.trim()
        ? req.body.clientId.trim().slice(0, 80)
        : undefined;

    const userId = req.user!.userId;
    const myRole = String(booking.driver) === userId ? 'driver' : 'passenger';

    if (clientId) {
      const existing = await TaxiMessage.findOne({ booking: booking._id, sender: userId, clientId });
      if (existing) {
        return sendSuccess(res, { message: serializeMessage(existing, userId) }, 'Message sent');
      }
    }

    let message;
    try {
      message = await TaxiMessage.create({
        booking: booking._id,
        trip: booking.trip,
        sender: userId,
        senderRole: myRole,
        text,
        clientId,
      });
    } catch (err: any) {
      if (err?.code === 11000 && clientId) {
        const existing = await TaxiMessage.findOne({ booking: booking._id, sender: userId, clientId });
        if (existing) return sendSuccess(res, { message: serializeMessage(existing, userId) }, 'Message sent');
      }
      throw err;
    }

    const otherId = myRole === 'driver' ? String(booking.passenger) : String(booking.driver);
    const sender = await User.findById(userId).select('name').lean();
    const senderName = (sender as any)?.name || '';
    emitToUser(otherId, 'taxi:message', {
      title: senderName ? `New message from ${senderName}` : myRole === 'driver' ? 'New message from your driver' : 'New message from your passenger',
      message: text,
      bookingId: String(booking._id),
      text,
      senderRole: myRole,
      senderName,
      messageId: String(message._id),
      createdAt: message.createdAt,
    });

    return sendSuccess(res, { message: serializeMessage(message, userId) }, 'Message sent', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** POST /api/taxi/bookings/:id/messages/read — mark the other party's messages read. */
export async function markTaxiMessagesRead(req: AuthRequest, res: Response) {
  try {
    const booking = await loadParticipantBooking(req, res);
    if (!booking) return;
    const userId = req.user!.userId;
    const myRole = String(booking.driver) === userId ? 'driver' : 'passenger';
    const otherRole = myRole === 'driver' ? 'passenger' : 'driver';
    const now = new Date();

    const result = await TaxiMessage.updateMany(
      { booking: booking._id, senderRole: otherRole, readAt: null },
      { $set: { readAt: now } },
    );
    const otherId = myRole === 'driver' ? String(booking.passenger) : String(booking.driver);
    if ((result.modifiedCount || 0) > 0) {
      emitToUser(otherId, 'taxi:message:read', {
        bookingId: String(booking._id),
        readerRole: myRole,
        readAt: now.toISOString(),
      });
    }
    return sendSuccess(res, { unread: 0, marked: result.modifiedCount || 0 }, 'Messages marked as read');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
