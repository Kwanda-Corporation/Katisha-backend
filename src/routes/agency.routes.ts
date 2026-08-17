import { Router } from 'express';
import { createAgency, getAgencies, getAgency, updateAgency, getAgencyStats, getPublicAgencies, getPublicAgencyById } from '../controllers/AgencyController';
import { authenticate, authorize } from '../middlewares/auth';
import { publicCache } from '../middlewares/cache';

const router = Router();

router.get('/public', publicCache, getPublicAgencies);
router.get('/public/:id', publicCache, getPublicAgencyById);
router.get('/', authenticate, getAgencies);
router.get('/:id', authenticate, getAgency);
router.get('/:id/stats', authenticate, getAgencyStats);
router.post('/', authenticate, authorize('agency_admin', 'system_admin'), createAgency);
router.patch('/:id', authenticate, authorize('agency_admin', 'system_admin'), updateAgency);

export default router;
