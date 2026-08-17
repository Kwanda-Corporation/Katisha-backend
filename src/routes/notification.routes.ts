import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import { getNotifications, markAsRead, createAnnouncement } from '../controllers/NotificationController';

const router = Router();

router.get('/', authenticate, getNotifications);
router.patch('/read', authenticate, markAsRead);
router.post('/announcement', authenticate, authorize('system_admin'), createAnnouncement);

export default router;
