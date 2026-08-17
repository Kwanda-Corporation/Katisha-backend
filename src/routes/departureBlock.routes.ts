import { Router } from 'express';
import {
  getBlockedDepartures, blockDeparture, unblockDeparture, getDepartureSchedule, getBlockedDates, getBlockedDeparturesPublic,
} from '../controllers/DepartureBlockController';
import { authenticate, authorize } from '../middlewares/auth';

const router = Router();

router.get('/public', getBlockedDeparturesPublic);
router.get('/', authenticate, authorize('agency_admin', 'agent'), getBlockedDepartures);
router.get('/blocked-dates', authenticate, authorize('agency_admin', 'agent'), getBlockedDates);
router.get('/schedule', authenticate, authorize('agency_admin', 'agent'), getDepartureSchedule);
router.post('/', authenticate, authorize('agency_admin', 'agent'), blockDeparture);
router.delete('/', authenticate, authorize('agency_admin', 'agent'), unblockDeparture);

export default router;
