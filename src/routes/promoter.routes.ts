import { Router } from 'express';
import {
  setupPromoter,
  getPromoterProfile,
  updatePromoterProfile,
  getPromoterStats,
  trackLinkClick,
  listPromoterReferrals,
  listPromoterEarnings,
  listPromoterPayouts,
  requestPromoterPayout,
  validateReferralCode,
  getBookingCommission,
  listPromoterApplications,
  reviewPromoterApplication,
} from '../controllers/PromoterController';
import { authenticate, authorize, optionalAuth } from '../middlewares/auth';
import { registerLimiter, trackClickLimiter } from '../middlewares/rateLimiter';

const router = Router();

/* ---- Public / customer-facing ---- */

// Signup works for both anonymous visitors and signed-in customers, so auth is
// optional here: `setupPromoter` branches on `req.user`.
router.post('/setup', registerLimiter, optionalAuth, setupPromoter);
router.get('/validate-code', optionalAuth, validateReferralCode);
router.post('/track-click', trackClickLimiter, trackLinkClick);

/* ---- Promoter self-service ---- */

router.use(authenticate);

router.get('/profile', authorize('promoter'), getPromoterProfile);
router.patch('/profile', authorize('promoter'), updatePromoterProfile);
router.get('/stats', authorize('promoter'), getPromoterStats);
router.get('/referrals', authorize('promoter'), listPromoterReferrals);
router.get('/earnings', authorize('promoter'), listPromoterEarnings);
router.get('/payouts', authorize('promoter'), listPromoterPayouts);
router.post('/payouts/request', authorize('promoter'), requestPromoterPayout);
router.get('/commissions/:bookingId', authorize('promoter'), getBookingCommission);

/* ---- Admin review queue ---- */

router.get('/applications', authorize('system_admin'), listPromoterApplications);
router.patch('/applications/:id', authorize('system_admin'), reviewPromoterApplication);

export default router;
