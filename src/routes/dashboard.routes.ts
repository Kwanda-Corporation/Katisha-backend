import { Router } from 'express';
import { getAdminDashboard, getAgencyDashboard, getAgentDashboard } from '../controllers/DashboardController';
import { authenticate, authorize } from '../middlewares/auth';

const router = Router();

router.get('/admin', authenticate, authorize('system_admin'), getAdminDashboard);
router.get('/agency', authenticate, authorize('agency_admin'), getAgencyDashboard);
router.get('/agent', authenticate, authorize('agent'), getAgentDashboard);

export default router;
