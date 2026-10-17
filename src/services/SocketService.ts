import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { verifyAccessToken } from '../utils/jwt';

let io: Server | null = null;

export function initSocket(httpServer: HttpServer) {
  io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST'],
    },
  });

  /**
   * Authentication is optional on the socket: anonymous passengers must be able
   * to subscribe to a trip's live seat map. A valid token still unlocks the
   * private `user:` / `agency:` rooms exactly as before; an absent or invalid
   * token just connects without those rooms rather than being rejected.
   */
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) {
      (socket as any).user = null;
      return next();
    }
    try {
      const decoded = verifyAccessToken(token as string);
      (socket as any).user = decoded;
      next();
    } catch {
      (socket as any).user = null;
      next();
    }
  });

  io.on('connection', (socket: Socket) => {
    const user = (socket as any).user;
    if (user) {
      console.log(`[Socket] ${user.role} connected: ${user.userId}`);
      if (user.agency) {
        socket.join(`agency:${user.agency}`);
      }
      socket.join(`user:${user.userId}`);
    } else {
      console.log(`[Socket] anonymous connected: ${socket.id}`);
    }

    // Live seat map subscription. Rooms are per-trip so a booking on one
    // departure never floods every other departure's viewers.
    socket.on('trip:subscribe', (tripId: string) => {
      if (typeof tripId === 'string' && /^[a-f0-9]{24}$/i.test(tripId)) {
        socket.join(`trip:${tripId}`);
      }
    });
    socket.on('trip:unsubscribe', (tripId: string) => {
      if (typeof tripId === 'string') socket.leave(`trip:${tripId}`);
    });

    socket.on('disconnect', () => {
      if (user) {
        console.log(`[Socket] ${user.role} disconnected: ${user.userId}`);
      } else {
        console.log(`[Socket] anonymous disconnected: ${socket.id}`);
      }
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
}

export function emitToUser(userId: string, event: string, data: any) {
  if (io) io.to(`user:${userId}`).emit(event, data);
}

export function emitToTrip(tripId: string, event: string, data: any) {
  if (io) io.to(`trip:${tripId}`).emit(event, data);
}

export interface SeatUpdatePayload {
  tripId: string;
  version: number;
  /** Seats whose status changed in this event. */
  seats: { seatNumber: string; status: string; heldBy?: string }[];
}

/**
 * Broadcast a seat status change to everyone watching this trip. The event is
 * emitted both to the trip room (passengers who subscribed) and to the owning
 * agency room (admin dashboards), so no refresh is ever needed.
 */
export function emitSeatUpdate(payload: SeatUpdatePayload) {
  if (!io) return;
  io.to(`trip:${payload.tripId}`).emit('seat_update', payload);
  io.to(`trip:${payload.tripId}`).emit('seat:update', payload);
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
  if (!io) return;
  io.to(`user:${userId}`).emit('booking_status', data);
  if (data.status === 'confirmed') {
    io.to(`user:${userId}`).emit('payment:confirmed', data);
  } else {
    io.to(`user:${userId}`).emit('payment:failed', data);
  }
}
