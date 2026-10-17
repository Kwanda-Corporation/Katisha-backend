import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import tripSeatRoutes from './tripSeat.routes';
import seatAdminRoutes from './seatAdmin.routes';
import busLayoutRoutes from './busLayout.routes';

/**
 * Versioned API surface (`/api/v1`). New, seat-selection-specific endpoints live
 * here so the legacy `/api` contract other screens depend on is never touched.
 */
const router = Router();

// Passenger-facing seat map + holds.
router.use('/trips', tripSeatRoutes);

// Agency / system admin seat and layout management.
router.use('/admin/trips', authenticate, authorize('agency_admin', 'system_admin'), seatAdminRoutes);
router.use('/admin/bus-layouts', authenticate, authorize('agency_admin', 'system_admin'), busLayoutRoutes);

export default router;
