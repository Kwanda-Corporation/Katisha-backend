import { Router } from 'express';
import {
  adminBlock,
  adminMarkTaken,
  adminRelease,
  adminUpdateLayout,
} from '../controllers/SeatAdminController';
import { createTrip, getTrip, listTrips } from '../controllers/TripController';

/**
 * Admin trip + seat management. Mounted under `/api/v1/admin/trips` behind
 * `authenticate` + `authorize('agency_admin','system_admin')`; every handler
 * additionally verifies the caller owns the trip's agency.
 */
const router = Router();

// Trip listings (must precede the `/:tripId` route).
router.get('/', listTrips);
router.post('/', createTrip);

// Per-seat admin actions.
router.post('/:tripId/seats/mark-taken', adminMarkTaken);
router.post('/:tripId/seats/release', adminRelease);
router.post('/:tripId/seats/block', adminBlock);
router.put('/:tripId/layout', adminUpdateLayout);

// Trip detail.
router.get('/:tripId', getTrip);

export default router;
