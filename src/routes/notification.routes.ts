import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import {
  getNotifications,
  markAsRead,
  markNotificationAsRead,
  createAnnouncement,
  deleteNotification,
} from '../controllers/NotificationController';

const router = Router();

router.get('/', authenticate, getNotifications);
router.patch('/read', authenticate, markAsRead);
// Aliases used by the mobile app and the older dashboard notification panel.
router.patch('/read-all', authenticate, markAsRead);
router.put('/read-all', authenticate, markAsRead);
router.patch('/mark-all-read', authenticate, markAsRead);
router.put('/mark-all-read', authenticate, markAsRead);
router.patch('/:id/status', authenticate, markNotificationAsRead);
router.patch('/:id', authenticate, markNotificationAsRead);
router.delete('/:id', authenticate, deleteNotification);
router.post('/announcement', authenticate, authorize('system_admin'), createAnnouncement);

export default router;
