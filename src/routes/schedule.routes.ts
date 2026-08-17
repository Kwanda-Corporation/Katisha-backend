import { Router } from 'express';
import {
  getWeeklySchedules, addWeeklySchedule, removeWeeklySchedule,
  getOverrides, addOverride, removeOverride,
  getEffectiveSchedule, getPublicSchedule,
} from '../controllers/ScheduleController';
import { authenticate, authorize } from '../middlewares/auth';

const router = Router();

router.get('/public', getPublicSchedule);
router.get('/weekly', authenticate, authorize('system_admin'), getWeeklySchedules);
router.post('/weekly', authenticate, authorize('system_admin'), addWeeklySchedule);
router.delete('/weekly', authenticate, authorize('system_admin'), removeWeeklySchedule);
router.get('/overrides', authenticate, authorize('system_admin'), getOverrides);
router.post('/overrides', authenticate, authorize('system_admin'), addOverride);
router.delete('/overrides', authenticate, authorize('system_admin'), removeOverride);
router.get('/effective', authenticate, authorize('system_admin'), getEffectiveSchedule);

export default router;
