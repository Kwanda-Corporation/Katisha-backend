import { Router } from 'express';
import {
  adminList,
  adminReset,
  adminUpsert,
  download,
  getDestination,
  getOptions,
  lookup,
} from '../controllers/TravelRequirementController';
import { authenticate, authorize } from '../middlewares/auth';

const router = Router();

// Public endpoints used by the booking wizard and My Trips.
router.get('/options', getOptions);
router.get('/lookup', lookup);
router.get('/destination', getDestination);
router.get('/download', download);

// System admin configuration.
router.get('/admin', authenticate, authorize('system_admin'), adminList);
router.put('/admin', authenticate, authorize('system_admin'), adminUpsert);
router.delete('/admin/:destinationCode/:group', authenticate, authorize('system_admin'), adminReset);

export default router;
