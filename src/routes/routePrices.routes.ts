import { Router, Response } from 'express';
import Route from '../models/Route';
import { sendSuccess, sendError } from '../utils/response';
import { authenticate, authorize, AuthRequest } from '../middlewares/auth';
import { revertExpiredPromotions } from '../utils/promotions';

const router = Router();

/** Map a Route document to the shape the admin pricing/promotions UI expects. */
function toRoutePrice(r: any) {
  const agency = r.agency as any;
  return {
    id: r._id.toString(),
    corridorKey: `${r.origin.toUpperCase().replace(/\s+/g, '_')}_${r.destination.toUpperCase().replace(/\s+/g, '_')}`,
    agency: agency ? { id: agency._id?.toString() ?? agency.toString(), name: agency.name } : null,
    origin: r.origin,
    destination: r.destination,
    via: r.via || '',
    currentPrice: r.price,
    originalPrice: r.originalPrice ?? null,
    promotionActive: !!r.promotionActive,
    promotionEndsAt: r.promotionEndsAt ? new Date(r.promotionEndsAt).toISOString() : null,
    promotionLabel: r.promotionLabel || '',
    priceHistory: [],
    isActive: r.status === 'active',
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

// ── Active promotions (system admin) ──────────────────────────────────────────
router.get('/promotions', authenticate, authorize('system_admin'), async (_req: AuthRequest, res: Response) => {
  try {
    await revertExpiredPromotions();
    const routes = await Route.find({ promotionActive: true, status: 'active' })
      .populate('agency', 'name')
      .sort({ updatedAt: -1 });
    return sendSuccess(res, { promotions: routes.map(toRoutePrice) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

router.get('/', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    await revertExpiredPromotions();
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const skip = (page - 1) * limit;
    const isActive = req.query.isActive;
    const search = req.query.search as string;

    const filter: any = {};
    if (isActive === 'true') filter.status = 'active';
    else if (isActive === 'false') filter.status = 'inactive';
    if (search) {
      const safeSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { origin: { $regex: safeSearch, $options: 'i' } },
        { destination: { $regex: safeSearch, $options: 'i' } },
        { via: { $regex: safeSearch, $options: 'i' } },
      ];
    }

    const total = await Route.countDocuments(filter);
    const routes = await Route.find(filter)
      .populate('agency', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    const mapped = routes.map(toRoutePrice);

    return res.json({
      ok: true,
      data: mapped,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

router.post('/', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { corridorKey, origin, destination, currentPrice, via } = req.body;
    const agencyId = req.user?.agency || req.body.agencyId;
    if (!origin || !destination || !currentPrice || !agencyId) {
      return sendError(res, 'Origin, destination, price, and agency are required');
    }

    const viaValue = typeof via === 'string' ? via.trim() : '';

    const existing = await Route.findOne({
      agency: agencyId,
      origin: { $regex: `^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
      destination: { $regex: `^${destination.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
      ...(viaValue ? { via: { $regex: `^${viaValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } } : { $or: [{ via: { $exists: false } }, { via: { $in: [null, ''] } }] }),
    });
    if (existing) {
      return sendError(res, 'This agency already has a route with the same origin, destination, and via');
    }

    const route = await Route.create({
      agency: agencyId,
      type: 'east_africa',
      origin,
      destination,
      via: viaValue || undefined,
      price: currentPrice,
      provinces: [],
    });
    return sendSuccess(res, {
      id: route._id.toString(),
      corridorKey: corridorKey || `${origin.toUpperCase()}_${destination.toUpperCase()}`,
      origin: route.origin,
      destination: route.destination,
      via: route.via || '',
      currentPrice: route.price,
      priceHistory: [],
      isActive: true,
      createdAt: route.createdAt.toISOString(),
      updatedAt: route.updatedAt.toISOString(),
    }, 'Route created', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

router.patch('/:id/price', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { price } = req.body;
    if (!price) return sendError(res, 'Price is required');
    const route = await Route.findById(req.params.id);
    if (!route) return sendError(res, 'Route not found', 404);
    if (req.user?.role === 'agency_admin' && route.agency?.toString() !== req.user.agency?.toString()) {
      return sendError(res, 'Cannot modify routes outside your agency', 403);
    }
    route.price = price;
    await route.save();
    return sendSuccess(res, {
      id: route._id.toString(),
      currentPrice: route.price,
    }, 'Price updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

// ── Promotions ────────────────────────────────────────────────────────────────
router.patch('/:id/promotion', authenticate, authorize('system_admin', 'agency_admin'), async (req: AuthRequest, res: Response) => {
  try {
    const { promotionPrice, promotionEndsAt, promotionLabel } = req.body;
    const price = Number(promotionPrice);
    if (!price || price <= 0) return sendError(res, 'A valid promotion price is required');

    const route = await Route.findById(req.params.id);
    if (!route) return sendError(res, 'Route not found', 404);
    if (req.user?.role === 'agency_admin' && route.agency?.toString() !== req.user.agency?.toString()) {
      return sendError(res, 'Cannot modify routes outside your agency', 403);
    }

    // First promotion: remember the fare we are discounting from.
    const base = route.promotionActive && typeof route.originalPrice === 'number'
      ? route.originalPrice
      : route.price;
    if (price >= base) {
      return sendError(res, 'Promotion price must be lower than the current price');
    }

    route.originalPrice = base;
    route.price = price;
    route.promotionActive = true;
    route.promotionLabel = typeof promotionLabel === 'string' ? promotionLabel.trim() : route.promotionLabel;
    route.promotionEndsAt = promotionEndsAt ? new Date(promotionEndsAt) : undefined;
    await route.save();

    return sendSuccess(res, { route: toRoutePrice({ ...route.toObject(), agency: route.agency }) }, 'Promotion activated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

router.delete('/:id/promotion', authenticate, authorize('system_admin', 'agency_admin'), async (req: AuthRequest, res: Response) => {
  try {
    const route = await Route.findById(req.params.id);
    if (!route) return sendError(res, 'Route not found', 404);
    if (req.user?.role === 'agency_admin' && route.agency?.toString() !== req.user.agency?.toString()) {
      return sendError(res, 'Cannot modify routes outside your agency', 403);
    }

    route.price = typeof route.originalPrice === 'number' ? route.originalPrice : route.price;
    route.promotionActive = false;
    route.originalPrice = undefined;
    route.promotionEndsAt = undefined;
    route.promotionLabel = undefined;
    await route.save();

    return sendSuccess(res, { id: route._id.toString(), currentPrice: route.price }, 'Promotion ended');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

router.patch('/:id/via', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const { via } = req.body;
    const viaValue = typeof via === 'string' ? via.trim() : '';
    const route = await Route.findById(req.params.id);
    if (!route) return sendError(res, 'Route not found', 404);
    if (req.user?.role === 'agency_admin' && route.agency?.toString() !== req.user.agency?.toString()) {
      return sendError(res, 'Cannot modify routes outside your agency', 403);
    }

    const conflict = await Route.findOne({
      _id: { $ne: route._id },
      agency: route.agency,
      origin: { $regex: `^${route.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
      destination: { $regex: `^${route.destination.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
      ...(viaValue
        ? { via: { $regex: `^${viaValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } }
        : { $or: [{ via: { $exists: false } }, { via: { $in: [null, ''] } }] }),
    });
    if (conflict) {
      return sendError(res, 'Another route already uses this via for the same origin, destination, and agency');
    }

    route.via = viaValue || undefined;
    await route.save();
    return sendSuccess(res, {
      id: route._id.toString(),
      via: route.via || '',
      updatedAt: route.updatedAt.toISOString(),
    }, 'Via updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

router.get('/:id/history', authenticate, async (req: AuthRequest, res: Response) => {
  return sendSuccess(res, { history: [] });
});

router.patch('/:id/deactivate', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const route = await Route.findById(req.params.id);
    if (!route) return sendError(res, 'Route not found', 404);
    if (req.user?.role === 'agency_admin' && route.agency?.toString() !== req.user.agency?.toString()) {
      return sendError(res, 'Cannot modify routes outside your agency', 403);
    }
    route.status = 'inactive';
    await route.save();
    return sendSuccess(res, null, 'Route deactivated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

router.delete('/:id', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const route = await Route.findById(req.params.id);
    if (!route) return sendError(res, 'Route not found', 404);
    if (req.user?.role === 'agency_admin' && route.agency?.toString() !== req.user.agency?.toString()) {
      return sendError(res, 'Cannot delete routes outside your agency', 403);
    }
    await Route.findByIdAndDelete(req.params.id);
    return sendSuccess(res, null, 'Route deleted');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
});

export default router;
