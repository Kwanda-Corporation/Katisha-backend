import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import User from '../models/User';
import { verifyAccessToken } from '../utils/jwt';
import { pushForUserEvent, pushToAgencyAgents } from './PushService';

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
