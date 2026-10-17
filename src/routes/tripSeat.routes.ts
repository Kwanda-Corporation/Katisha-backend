import { Router } from 'express';
import { optionalAuth } from '../middlewares/auth';
import {
  getTripSeats,
  releaseTripHolds,
  reserveTripSeats,
  resolveTripHandler,
} from '../controllers/TripSeatController';

const router = Router();

// Live seat map for a trip (public).
router.get('/:tripId/seats', optionalAuth, getTripSeats);
// Find-or-create the trip for a departure (public).
router.post('/resolve', resolveTripHandler);
// Place a short-lived hold while checking out (public, session-scoped).
router.post('/:tripId/seats/reserve', optionalAuth, reserveTripSeats);
// Release the caller's own holds (public, session-scoped).
router.post('/:tripId/seats/release', optionalAuth, releaseTripHolds);

export default router;
