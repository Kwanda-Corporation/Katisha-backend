import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import mongoose from 'mongoose';
import User from '../models/User';
import TaxiBooking from '../models/TaxiBooking';
import { verifyAccessToken } from '../utils/jwt';
import { pushForUserEvent, pushToAgencyAgents, sendPushToUser } from './PushService';

let io: Server | null = null;

export function initSocket(httpServer: HttpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) return next(new Error('Authentication required'));
    try {
      const decoded = verifyAccessToken(token as string);
      // The access token only carries the legacy `role`, not the agency. Read
      // the account so agency-bound users (agents and admins) join their
      // `agency:<id>` room — otherwise real-time booking events never reach
      // them and every agency view had to poll.
      const user = await User.findById(decoded.userId).select(
        'role roles agency isActive',
      );
      if (!user || !user.isActive) {
        return next(new Error('Invalid token'));
      }
      (socket as any).user = {
        ...decoded,
        role: user.role || decoded.role,
        roles:
          Array.isArray(user.roles) && user.roles.length > 0
            ? user.roles
            : [user.role],
        agency: user.agency ? String(user.agency) : undefined,
      };
      next();
    } catch {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket: Socket) => {
    const user = (socket as any).user;
    console.log(`[Socket] ${user.role} connected: ${user.userId}`);

    if (user.agency) {
      socket.join(`agency:${user.agency}`);
    }
    socket.join(`user:${user.userId}`);

    // In-app voice calls: relay WebRTC signalling (invite / ringing / accept /
    // decline / end) to the other participant of the booking, and wake a
    // backgrounded app with a high-priority push on the initial invite.
    socket.on('taxi:call:signal', async (payload: any, ack?: (res: any) => void) => {
      const reply = (res: any) => {
        if (typeof ack === 'function') ack(res);
      };
      try {
        const bookingId = String(payload?.bookingId || '');
        const callId = String(payload?.callId || '').slice(0, 80);
        const kind = String(payload?.kind || '');
        const allowedKinds = ['invite', 'ringing', 'accept', 'offer', 'ice', 'decline', 'end', 'busy'];
        if (!bookingId || !callId || !allowedKinds.includes(kind) || !mongoose.isValidObjectId(bookingId)) {
          return reply({ ok: false, error: 'Invalid call signal' });
        }
        const booking = await TaxiBooking.findById(bookingId).select('passenger driver status');
        if (!booking) return reply({ ok: false, error: 'Booking not found' });

        const userId = String(user.userId);
        let toId: string;
        let toRole: 'passenger' | 'driver';
        if (String(booking.driver) === userId) {
          toId = String(booking.passenger);
          toRole = 'passenger';
        } else if (String(booking.passenger) === userId) {
          toId = String(booking.driver);
          toRole = 'driver';
        } else {
          return reply({ ok: false, error: 'Not a participant of this ride' });
        }
        // Hang-up signals must always reach the other side, even if the ride
        // was just completed/cancelled while a call was still up.
        const teardownKinds = ['decline', 'end', 'busy'];
        if (
          !teardownKinds.includes(kind) &&
          !['confirmed', 'driver_arrived', 'passenger_onboard', 'in_progress'].includes(booking.status)
        ) {
          return reply({ ok: false, error: 'This ride is not active' });
        }

        const fromRole = toRole === 'passenger' ? 'driver' : 'passenger';
        const relay = {
          bookingId,
          callId,
          kind,
          from: userId,
          fromRole,
          data: payload?.data ?? null,
          at: new Date().toISOString(),
        };
        if (io) io.to(`user:${toId}`).emit('taxi:call:signal', relay);

        if (kind === 'invite') {
          let callerName = '';
          try {
            const caller = await User.findById(userId).select('name').lean();
            callerName = (caller as any)?.name || '';
          } catch {}
          void sendPushToUser(toId, {
            title: 'Incoming call',
            body: `${callerName || (fromRole === 'driver' ? 'Your driver' : 'Your passenger')} is calling…`,
            type: 'taxi_call_invite',
            entityId: bookingId,
            data: { bookingId, callId, callerName, callerRole: fromRole, from: userId },
          });
        }
        return reply({ ok: true });
      } catch (err) {
        return reply({ ok: false, error: (err as Error).message || 'Call signal failed' });
      }
    });

    socket.on('disconnect', () => {
      console.log(`[Socket] ${user.role} disconnected: ${user.userId}`);
    });
  });

  return io;
}

export function getIO(): Server {
  if (!io) throw new Error('Socket.io not initialized');
  return io;
}

export function closeSocket() {
  if (io) io.close();
  io = null;
}

export function emitToAgency(agencyId: string, event: string, data: any) {
  if (io) io.to(`agency:${agencyId}`).emit(event, data);
  // The agency room only contains apps with an open socket. Mirror the
  // actionable new-booking alert to FCM so agents still get it when the app is
  // backgrounded or closed.
  if (event === 'new_booking') {
    void pushToAgencyAgents(agencyId, event, data);
  }
}

export function emitToUser(userId: string, event: string, data: any) {
  if (io) io.to(`user:${userId}`).emit(event, data);
  // Mirror the alert to FCM so a backgrounded/closed app is woken by the OS.
  pushForUserEvent(userId, event, data);
}

/**
 * Emit both `booking_status` and `payment:confirmed` / `payment:failed` so
 * both the web frontend (listens for `booking_status`) and the mobile app
 * (listens for `payment:confirmed`) receive the update through at least one
 * channel. The mobile also listens for `booking_status` after its event-name
 * fix, so this is belt-and-suspenders.
 */
export function emitPaymentStatus(userId: string, data: {
  bookingId: string;
  referenceCode: string;
  status: 'confirmed' | 'failed';
}) {
  if (io) {
    io.to(`user:${userId}`).emit('booking_status', data);
    if (data.status === 'confirmed') {
      io.to(`user:${userId}`).emit('payment:confirmed', data);
    } else {
      io.to(`user:${userId}`).emit('payment:failed', data);
    }
  }

  // One push per payment outcome (the socket deliberately emits two event names
  // for client compatibility, but the user only needs one notification).
  pushForUserEvent(
    userId,
    data.status === 'confirmed' ? 'payment:confirmed' : 'payment:failed',
    data,
  );
}
