import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import { getUsers, toggleUserStatus, deleteUser, getAgentAssignedRoutes, updateAgentAssignedRoutes } from '../controllers/UserController';

const router = Router();

router.get('/', authenticate, authorize('agency_admin', 'system_admin'), getUsers);
router.get('/:id/assigned-routes', authenticate, authorize('agency_admin', 'system_admin'), getAgentAssignedRoutes);
router.patch('/:id/assigned-routes', authenticate, authorize('agency_admin', 'system_admin'), updateAgentAssignedRoutes);
router.patch('/:id/status', authenticate, authorize('agency_admin', 'system_admin'), toggleUserStatus);
router.delete('/:id', authenticate, authorize('system_admin', 'agency_admin'), deleteUser);

export default router;
