import { Router } from 'express';
import { createRoute, createBulkRoutes, getRoutes, getRoute, updateRoute, deleteRoute, searchRoutes, getAgencyRoutes } from '../controllers/RouteController';
import { authenticate, authorize } from '../middlewares/auth';

const router = Router();

// Route results include dynamic prices and service fees, so they must never be
// HTTP-cached. Offline support is handled by the client's IndexedDB cache.
router.get('/search', searchRoutes);
router.get('/', getRoutes);
router.get('/agency/:agencyId', getAgencyRoutes);
router.get('/:id', getRoute);
router.post('/', authenticate, authorize('agency_admin', 'system_admin'), createRoute);
router.post('/bulk', authenticate, authorize('agency_admin', 'system_admin'), createBulkRoutes);
router.patch('/:id', authenticate, authorize('agency_admin', 'system_admin'), updateRoute);
router.delete('/:id', authenticate, authorize('agency_admin', 'system_admin'), deleteRoute);

export default router;
