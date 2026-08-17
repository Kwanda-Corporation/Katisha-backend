import { Router } from 'express';
import { pawaPayCallback, pawaPayoutCallback } from '../controllers/PawaPayCallbackController';

// Mounted in server.ts BEFORE the global /api rate limiter so pawaPay's
// callback delivery is never throttled.
const router = Router();

router.post('/api/payments/pawapay/callback', pawaPayCallback);
router.post('/api/payments/pawapay/payout-callback', pawaPayoutCallback);

export default router;
