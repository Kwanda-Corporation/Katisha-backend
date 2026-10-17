import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import {
  getActiveAnnouncement,
  listAnnouncements,
  createAnnouncement,
  updateAnnouncement,
  deleteAnnouncement,
} from '../controllers/AnnouncementController';

const router = Router();

router.get('/active', getActiveAnnouncement);
router.get('/', authenticate, authorize('system_admin'), listAnnouncements);
router.post('/', authenticate, authorize('system_admin'), createAnnouncement);
router.patch('/:id', authenticate, authorize('system_admin'), updateAnnouncement);
router.delete('/:id', authenticate, authorize('system_admin'), deleteAnnouncement);

export default router;
