import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import { getAgencyAnalytics, getSystemAnalytics } from '../controllers/AnalyticsController';
import { generateAgencyReport } from '../controllers/ReportController';

const router = Router();

router.get('/agency', authenticate, authorize('agency_admin', 'agent'), getAgencyAnalytics);
router.get('/agency/report', authenticate, authorize('agency_admin', 'agent', 'system_admin'), generateAgencyReport);
router.get('/system', authenticate, authorize('system_admin'), getSystemAnalytics);

export default router;
