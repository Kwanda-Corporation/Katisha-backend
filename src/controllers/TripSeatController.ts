import { Response } from 'express';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import {
  buildSeatMap,
  canManageTrip,
  resolveTrip,
  reserveSeats,
  releaseSeats,
} from '../services/SeatService';
import Trip from '../models/Trip';
import { handleSeatError, parseSeatNumbers } from './seatResponse';

/**
 * GET /api/v1/trips/:tripId/seats
 * Public. Returns the stored layout plus the live status of every seat.
 * Admin callers (agency owner / system admin) additionally receive passenger
 * metadata per occupied seat.
 */
export async function getTripSeats(req: AuthRequest, res: Response) {
  try {
    const { tripId } = req.params;
    const clientId = typeof req.query.clientId === 'string' ? req.query.clientId : undefined;

    let includePassenger = false;
    if (req.user) {
      const trip = await Trip.findById(tripId).select('agency');
      if (trip && canManageTrip(req.user, trip)) includePassenger = true;
    }

    const map = await buildSeatMap(tripId, { clientId, includePassenger });
    return sendSuccess(res, map);
  } catch (err) {
    return handleSeatError(res, err);
  }
}

/**
 * POST /api/v1/trips/resolve
 * Public. Finds or creates the trip for a (agency, route, date, time) tuple so
 * the passenger flow can obtain a tripId. Body:
 * { agencyId, routeId, travelDate, travelTime, price?, busLayoutId? }
 */
export async function resolveTripHandler(req: AuthRequest, res: Response) {
  try {
    const { agencyId, routeId, travelDate, travelTime, price, busLayoutId } = req.body || {};
    if (!agencyId || !routeId || !travelDate || !travelTime) {
      return sendError(res, 'agencyId, routeId, travelDate and travelTime are required');
    }
    const { trip, layout, created } = await resolveTrip({
      agencyId,
      routeId,
      travelDate,
      travelTime,
      price: price != null ? Number(price) : undefined,
      busLayoutId,
      createdBy: req.user?.userId,
    });
    return sendSuccess(
      res,
      {
        tripId: String(trip._id),
        created,
        totalSeats: layout.totalSeats,
        seatVersion: trip.seatVersion,
      },
      created ? 'Trip created' : 'Trip found',
      created ? 201 : 200,
    );
  } catch (err) {
    return handleSeatError(res, err);
  }
}

/**
 * POST /api/v1/trips/:tripId/seats/reserve
 * Public. Places a short-lived hold on the requested seats for a checkout.
 * Body: { seatNumbers: string[], clientId: string, ttlMinutes?: number }
 */
export async function reserveTripSeats(req: AuthRequest, res: Response) {
  try {
    const { tripId } = req.params;
    const seatNumbers = parseSeatNumbers(req.body?.seatNumbers);
    const clientId = String(req.body?.clientId || '').trim();
    if (!clientId) return sendError(res, 'clientId is required');
    if (!seatNumbers.length) return sendError(res, 'At least one seat is required');

    const ttlMinutes = req.body?.ttlMinutes != null ? Math.max(1, Math.min(30, Number(req.body.ttlMinutes))) : undefined;
    const result = await reserveSeats({
      tripId,
      seatNumbers,
      status: 'held',
      heldBy: clientId,
      ttlMinutes,
      actor: req.user?.userId,
    });
    return sendSuccess(res, result, 'Seats held');
  } catch (err) {
    return handleSeatError(res, err);
  }
}

/**
 * POST /api/v1/trips/:tripId/seats/release
 * Public. Releases the caller's own holds. Body: { seatNumbers, clientId }
 */
export async function releaseTripHolds(req: AuthRequest, res: Response) {
  try {
    const { tripId } = req.params;
    const seatNumbers = parseSeatNumbers(req.body?.seatNumbers);
    const clientId = String(req.body?.clientId || '').trim();
    if (!clientId) return sendError(res, 'clientId is required');
    const result = await releaseSeats({ tripId, seatNumbers, actor: req.user?.userId, onlyOwnedBy: clientId });
    return sendSuccess(res, result, 'Seats released');
  } catch (err) {
    return handleSeatError(res, err);
  }
}
