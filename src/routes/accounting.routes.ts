import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import {
  getPayoutSummary,
  updatePayoutPhone,
  runPayoutNow,
} from '../controllers/AccountingController';

const router = Router();

router.get('/payouts/summary', authenticate, authorize('system_admin'), getPayoutSummary);
router.put('/payouts/phone', authenticate, authorize('system_admin'), updatePayoutPhone);
router.post('/payouts/run', authenticate, authorize('system_admin'), runPayoutNow);

export default router;
