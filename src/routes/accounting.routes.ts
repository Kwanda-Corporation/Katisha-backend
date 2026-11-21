import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/auth';
import { payoutLimiter } from '../middlewares/rateLimiter';
import {
  getPayoutSummary,
  getPayoutHistory,
  updatePayoutPhone,
  getPayableBookings,
  executeManualPayout,
  setPayoutPin,
} from '../controllers/AccountingController';

const router = Router();

router.get('/payouts/summary', authenticate, authorize('system_admin'), getPayoutSummary);
router.get('/payouts/history', authenticate, authorize('system_admin'), getPayoutHistory);
router.get('/payouts/payable', authenticate, authorize('system_admin'), getPayableBookings);
router.put('/payouts/phone', authenticate, authorize('system_admin'), updatePayoutPhone);
router.post('/payouts/pin', authenticate, authorize('system_admin'), setPayoutPin);
// Payouts are manual and PIN-gated. payoutLimiter keeps the PIN unguessable.
router.post(
  '/payouts/execute',
  authenticate,
  authorize('system_admin'),
  payoutLimiter,
  executeManualPayout
);

export default router;
