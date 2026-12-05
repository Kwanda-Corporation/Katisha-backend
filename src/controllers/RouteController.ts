import { Response } from 'express';
import Route from '../models/Route';
import Agency from '../models/Agency';
import { sendSuccess, sendError } from '../utils/response';
import { serviceFeeFor } from '../utils/serviceFee';
import { revertExpiredPromotions } from '../utils/promotions';
import { AuthRequest } from '../middlewares/auth';

export async function createRoute(req: AuthRequest, res: Response) {
  try {
    const { agencyId, type, origin, destination, price, via, provinces, countries, estimatedDuration, departureTimes } = req.body;
    
    if (!agencyId || !type || !origin || !destination || !price) {
      return sendError(res, 'Agency, type, origin, destination, and price are required');
    }

    const agency = await Agency.findById(agencyId);
    if (!agency) return sendError(res, 'Agency not found', 404);

    const route = await Route.create({
      agency: agencyId,
      type, origin, destination, price,
      via: typeof via === 'string' && via.trim() ? via.trim() : undefined,
      provinces: provinces || [],
      countries: countries || [],
      estimatedDuration,
      departureTimes: departureTimes || [],
    });

    return sendSuccess(res, { route }, 'Route created', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function createBulkRoutes(req: AuthRequest, res: Response) {
  try {
    const { routes } = req.body;
    if (!Array.isArray(routes) || routes.length === 0) {
      return sendError(res, 'routes array is required and must not be empty');
    }

    const results: any[] = [];
    const errors: any[] = [];

    for (let i = 0; i < routes.length; i++) {
      const { agencyId, type, origin, destination, price, via, provinces, countries, estimatedDuration, departureTimes } = routes[i];
      if (!agencyId || !origin || !destination || !price) {
        errors.push({ index: i, message: 'Missing required fields (agencyId, origin, destination, price)' });
        continue;
      }
      try {
        const route = await Route.create({
          agency: agencyId,
          type: type || 'east_africa',
          origin,
          destination,
          price,
          via: typeof via === 'string' && via.trim() ? via.trim() : undefined,
          provinces: provinces || [],
          countries: countries || [],
          estimatedDuration,
          departureTimes: departureTimes || [],
        });
        results.push(route);
      } catch (err: any) {
        errors.push({ index: i, message: err.message });
      }
    }

    return sendSuccess(res, { created: results.length, failed: errors.length, routes: results, errors }, 'Bulk routes processed');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getRoutes(req: AuthRequest, res: Response) {
  try {
    let filter: any = { status: 'active' };
    if (req.query.agencyId) filter.agency = req.query.agencyId;
    if (req.query.type) filter.type = req.query.type;
    if (req.query.origin) filter.origin = { $regex: (req.query.origin as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    if (req.query.destination) filter.destination = { $regex: (req.query.destination as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    if (req.query.province) filter.provinces = req.query.province;

    if (req.user?.role === 'agency_admin') {
      const agencies = await Agency.find({ createdBy: req.user.userId }).select('_id');
      const agencyIds = agencies.map(a => a._id);
      filter.agency = { $in: agencyIds };
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
    const skip = (page - 1) * limit;

    const total = await Route.countDocuments(filter);
    const routes = await Route.find(filter).populate('agency', 'name logo').sort({ createdAt: -1 }).skip(skip).limit(limit);
    return sendSuccess(res, { routes, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getRoute(req: AuthRequest, res: Response) {
  try {
    const route = await Route.findById(req.params.id).populate('agency', 'name logo email phone');
    if (!route) return sendError(res, 'Route not found', 404);
    return sendSuccess(res, { route });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function updateRoute(req: AuthRequest, res: Response) {
  try {
    const allowedFields = ['type', 'origin', 'destination', 'price', 'via', 'provinces', 'countries', 'estimatedDuration', 'departureTimes', 'status'];
    const updates: Record<string, any> = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    const route = await Route.findByIdAndUpdate(req.params.id, updates, { new: true });
    if (!route) return sendError(res, 'Route not found', 404);
    return sendSuccess(res, { route }, 'Route updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function deleteRoute(req: AuthRequest, res: Response) {
  try {
    const route = await Route.findByIdAndUpdate(req.params.id, { status: 'inactive' }, { new: true });
    if (!route) return sendError(res, 'Route not found', 404);
    return sendSuccess(res, null, 'Route deactivated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function searchRoutes(req: AuthRequest, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const { origin, destination, type, date } = req.query;
    
    if (!origin || !destination) {
      return sendError(res, 'Origin and destination are required');
    }

    await revertExpiredPromotions();

    const originRegex = { $regex: (origin as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    const destRegex = { $regex: (destination as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };

    const filter: any = {
      status: 'active',
      $or: [
        // Route origin matches, route destination matches
        { origin: originRegex, destination: destRegex },
        // Route origin matches, the via point is the destination
        { origin: originRegex, via: destRegex },
        // The via point is the origin, route destination matches
        { via: originRegex, destination: destRegex },
      ],
    };

    if (type) filter.type = type;

    const routes = await Route.find(filter).populate('agency', 'name logo email phone provinces featured rating reviewCount priceNote amenities highlighted').sort({ price: 1 });

    const result = routes.map(route => ({
      ...route.toObject(),
      effectivePrice: route.price,
      systemFeePerSeat: serviceFeeFor(route.price),
    }));

    return sendSuccess(res, { routes: result });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgencyRoutes(req: AuthRequest, res: Response) {
  try {
    const { agencyId } = req.params;
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
    const skip = (page - 1) * limit;

    const filter: any = { agency: agencyId, status: 'active' };
    const total = await Route.countDocuments(filter);
    const routes = await Route.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit);
    return sendSuccess(res, { routes, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
