import { Response } from 'express';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import Trip from '../models/Trip';
import BusLayout from '../models/BusLayout';
import Route from '../models/Route';
import Agency from '../models/Agency';
import { normalizeTravelDate, resolveTrip } from '../services/SeatService';

/** Scope admin trip queries to the caller's agency unless they are a system admin. */
function agencyScope(req: AuthRequest, requested?: string): string | undefined {
  const roles = req.user?.roles?.length ? req.user.roles : [req.user?.role];
  if (roles.includes('system_admin')) return requested;
  return req.user?.agency;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** GET /api/v1/admin/trips?agencyId&routeId&from&to&status&page&limit */
export async function listTrips(req: AuthRequest, res: Response) {
  try {
    const { routeId, from, to, status } = req.query as Record<string, string>;
    const roles = req.user?.roles?.length ? req.user.roles : [req.user?.role];
    const isSystemAdmin = roles.includes('system_admin');
    const agencyId = agencyScope(req, req.query.agencyId as string | undefined);
    if (!agencyId && !isSystemAdmin) return sendError(res, 'agencyId is required', 400);

    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '20'), 10) || 20));

    const filter: any = {};
    if (agencyId) filter.agency = agencyId;
    if (routeId) filter.route = routeId;
    if (status) filter.status = status;
    if (from || to) {
      filter.travelDate = {};
      if (from) filter.travelDate.$gte = normalizeTravelDate(from);
      if (to) filter.travelDate.$lte = normalizeTravelDate(to);
    }

    // Free-text search across the whole catalogue: match the route's
    // origin/destination/via, the agency name and the departure time. Resolved
    // server-side so results aren't limited to the first page of trips.
    const search = String(req.query.search || '').trim();
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      const [routeIds, agencyIds] = await Promise.all([
        Route.find({ $or: [{ origin: rx }, { destination: rx }, { via: rx }] }).distinct('_id'),
        Agency.find({ name: rx }).distinct('_id'),
      ]);
      filter.$or = [
        { route: { $in: routeIds } },
        { agency: { $in: agencyIds } },
        { travelTime: rx },
      ];
    }

    const [trips, total] = await Promise.all([
      Trip.find(filter)
        .populate('route', 'origin destination via price')
        .populate('agency', 'name logo')
        .populate('busLayout', 'name totalSeats')
        .sort({ travelDate: 1, travelTime: 1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Trip.countDocuments(filter),
    ]);

    return sendSuccess(res, { trips, total, page, limit });
  } catch (err: any) {
    return sendError(res, err.message || 'Unable to list trips', 500);
  }
}

/** GET /api/v1/admin/trips/:tripId */
export async function getTrip(req: AuthRequest, res: Response) {
  try {
    const trip = await Trip.findById(req.params.tripId)
      .populate('route', 'origin destination via price')
      .populate('agency', 'name logo')
      .populate('busLayout', 'name totalSeats rows');
    if (!trip) return sendError(res, 'Trip not found', 404);
    const roles = req.user?.roles?.length ? req.user.roles : [req.user?.role];
    if (!roles.includes('system_admin') && String(trip.agency?._id || trip.agency) !== String(req.user?.agency)) {
      return sendError(res, 'Access denied', 403);
    }
    return sendSuccess(res, { trip });
  } catch (err: any) {
    return sendError(res, err.message || 'Unable to load trip', 500);
  }
}

/** POST /api/v1/admin/trips — create or fetch a trip with an assigned layout. */
export async function createTrip(req: AuthRequest, res: Response) {
  try {
    const { routeId, travelDate, travelTime, price, busLayoutId } = req.body || {};
    if (!routeId || !travelDate || !travelTime) {
      return sendError(res, 'routeId, travelDate and travelTime are required');
    }
    const roles = req.user?.roles?.length ? req.user.roles : [req.user?.role];
    const agencyId = roles.includes('system_admin') ? req.body?.agencyId : req.user?.agency;
    if (!agencyId) return sendError(res, 'agencyId is required', 400);

    if (busLayoutId) {
      const layout = await BusLayout.findById(busLayoutId);
      if (!layout) return sendError(res, 'Bus layout not found', 404);
    }

    const { trip, created } = await resolveTrip({
      agencyId,
      routeId,
      travelDate,
      travelTime,
      price: price != null ? Number(price) : undefined,
      busLayoutId,
      createdBy: req.user?.userId,
    });
    return sendSuccess(res, { trip }, created ? 'Trip created' : 'Trip found', created ? 201 : 200);
  } catch (err: any) {
    const status = err?.status || 500;
    return sendError(res, err.message || 'Unable to create trip', status);
  }
}
