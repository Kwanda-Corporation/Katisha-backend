import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import { getSettings, updateSetting, updateSettings } from '../controllers/SystemSettingController';

const router = Router();

router.get('/', authenticate, getSettings);
router.put('/', authenticate, authorize('system_admin'), updateSetting);
router.put('/bulk', authenticate, authorize('system_admin'), updateSettings);

export default router;
