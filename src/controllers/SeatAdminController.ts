import { Response } from 'express';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import {
  blockSeats,
  canManageTrip,
  changeTripLayout,
  markSeatsTaken,
  releaseSeats,
} from '../services/SeatService';
import Trip from '../models/Trip';
import { handleSeatError, parseSeatNumbers } from './seatResponse';

/**
 * Loads the trip and asserts the caller may administer it. Agency admins are
 * scoped to their own agency's trips; system admins may manage any trip.
 * Returns the trip, or sends the error response and returns null.
 */
async function requireTripAccess(req: AuthRequest, res: Response) {
  const { tripId } = req.params;
  const trip = await Trip.findById(tripId).select('agency route travelDate travelTime');
  if (!trip) {
    sendError(res, 'Trip not found', 404);
    return null;
  }
  if (!canManageTrip(req.user, trip)) {
    sendError(res, 'You can only manage your own agency’s trips', 403);
    return null;
  }
  return trip;
}

/** POST /api/v1/admin/trips/:tripId/seats/mark-taken */
export async function adminMarkTaken(req: AuthRequest, res: Response) {
  try {
    const trip = await requireTripAccess(req, res);
    if (!trip) return;
    const seatNumbers = parseSeatNumbers(req.body?.seatNumbers);
    const { passengerName, passengerPhone, note, paymentMethod } = req.body || {};
    const result = await markSeatsTaken({
      tripId: String(trip._id),
      seatNumbers,
      passengerName,
      passengerPhone,
      note,
      paymentMethod,
      actor: req.user?.userId,
    });
    return sendSuccess(res, result, 'Seats marked as taken');
  } catch (err) {
    return handleSeatError(res, err);
  }
}

/** POST /api/v1/admin/trips/:tripId/seats/release */
export async function adminRelease(req: AuthRequest, res: Response) {
  try {
    const trip = await requireTripAccess(req, res);
    if (!trip) return;
    const seatNumbers = parseSeatNumbers(req.body?.seatNumbers);
    const reason = req.body?.reason;
    const result = await releaseSeats({
      tripId: String(trip._id),
      seatNumbers,
      reason,
      actor: req.user?.userId,
    });
    return sendSuccess(res, result, 'Seats released');
  } catch (err) {
    return handleSeatError(res, err);
  }
}

/** POST /api/v1/admin/trips/:tripId/seats/block */
export async function adminBlock(req: AuthRequest, res: Response) {
  try {
    const trip = await requireTripAccess(req, res);
    if (!trip) return;
    const seatNumbers = parseSeatNumbers(req.body?.seatNumbers);
    const note = req.body?.note;
    const result = await blockSeats({ tripId: String(trip._id), seatNumbers, note, actor: req.user?.userId });
    return sendSuccess(res, result, 'Seats blocked');
  } catch (err) {
    return handleSeatError(res, err);
  }
}

/**
 * PUT /api/v1/admin/trips/:tripId/layout
 * Body: { layoutId } | { layout: SeatLayoutJSON } | { config: {...} }
 * Refuses to remove any seat that is currently occupied (409 with the seats).
 */
export async function adminUpdateLayout(req: AuthRequest, res: Response) {
  try {
    const trip = await requireTripAccess(req, res);
    if (!trip) return;
    const { layoutId, layout, config } = req.body || {};
    const result = await changeTripLayout({
      tripId: String(trip._id),
      layoutId,
      layout,
      config,
      actor: req.user?.userId,
    });
    return sendSuccess(res, result, 'Trip layout updated');
  } catch (err) {
    return handleSeatError(res, err);
  }
}
