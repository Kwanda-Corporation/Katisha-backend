import { Router } from 'express';
import { authenticate, authorize, optionalAuth } from '../middlewares/auth';
import { driverApplyLimiter, mobilePayLimiter } from '../middlewares/rateLimiter';
import { uploadTaxiDocument } from '../middlewares/uploadTaxiDocs';
import {
  applyAsDriver,
  getMyDriverProfile,
  getMyTrip,
  getTaxiConfig,
  listMyTrips,
  listMyVehicles,
  publishTrip,
  registerVehicle,
  setDriverStatus,
  updateMyDriverProfile,
  uploadDriverDocument,
} from '../controllers/TaxiDriverController';
import {
  listDrivers,
  listVehicles,
  reviewDriver,
  reviewVehicle,
} from '../controllers/TaxiAdminController';
import {
  cancelMyTaxiBooking,
  createTaxiBooking,
  getMyTaxiBooking,
  listMyTaxiBookings,
  rateMyTaxiBooking,
  reverseTaxiPlace,
  searchTaxi,
  searchTaxiPlaces,
} from '../controllers/TaxiPassengerController';
import {
  acceptBooking,
  cancelTrip,
  completePassengerTrip,
  completeTrip,
  getDriverBooking,
  getDriverBookingRoute,
  getDriverEarnings,
  listDriverBookings,
  listDriverRequests,
  listTripBookings,
  markDriverArrived,
  markDriverEnRoute,
  markPassengerNoShow,
  markPassengerOnboard,
  markTaxiNotificationsRead,
  rejectBooking,
  setTripAccepting,
  startPassengerTrip,
  startTrip,
  updateTripLocation,
} from '../controllers/TaxiTripController';
import {
  listTaxiMessages,
  markTaxiMessagesRead,
  sendTaxiMessage,
} from '../controllers/TaxiChatController';

/**
 * Intercity taxi API.
 *
 *   public      GET  /config
 *   any account POST /driver/documents, POST /driver/apply, GET /driver/profile
 *               GET  /places, /places/reverse, POST /search
 *               POST /bookings, GET /bookings, /bookings/:id,
 *               POST /bookings/:id/cancel, POST /bookings/:id/rate
 *   driver      /driver/vehicles, /driver/trips (+ start/location/accepting/cancel/complete)
 *               /driver/requests, /driver/bookings (+ accept/reject/arrived/onboard/start/complete/no-show)
 *               /driver/earnings
 *   admin       /admin/drivers, /admin/vehicles (+ /:id/review)
 */
const router = Router();

router.get('/config', getTaxiConfig);

/* ---- Public discovery: guests can browse before signing in (like buses) ---- */
router.get('/places', searchTaxiPlaces);
router.get('/places/reverse', reverseTaxiPlace);
router.post('/search', searchTaxi);

/* ---- Booking: signed-in passenger, or guest auto-registered on first hire ---- */
router.post('/bookings', mobilePayLimiter, optionalAuth, createTaxiBooking);

router.use(authenticate);

/* ---- Driver onboarding (any signed-in account may apply) ---- */
router.post('/driver/documents', uploadTaxiDocument, uploadDriverDocument);
router.post('/driver/apply', driverApplyLimiter, applyAsDriver);
router.get('/driver/profile', getMyDriverProfile);
router.patch('/driver/profile', updateMyDriverProfile);
router.patch('/driver/status', setDriverStatus);

/* ---- Passenger: own bookings ---- */
router.get('/bookings', listMyTaxiBookings);
router.get('/bookings/:id', getMyTaxiBooking);
router.post('/bookings/:id/cancel', cancelMyTaxiBooking);
router.post('/bookings/:id/rate', rateMyTaxiBooking);

/* ---- Taxi chat (passenger + driver of one booking) ---- */
router.get('/bookings/:id/messages', listTaxiMessages);
router.post('/bookings/:id/messages', sendTaxiMessage);
router.post('/bookings/:id/messages/read', markTaxiMessagesRead);

/* ---- Driver: cars, trips, going online ---- */
router.get('/driver/vehicles', authorize('driver'), listMyVehicles);
router.post('/driver/vehicles', authorize('driver'), registerVehicle);

router.get('/driver/trips', authorize('driver'), listMyTrips);
router.post('/driver/trips', authorize('driver'), publishTrip);
router.get('/driver/trips/:id', authorize('driver'), getMyTrip);
router.post('/driver/trips/:id/start', authorize('driver'), startTrip);
router.post('/driver/trips/:id/location', authorize('driver'), updateTripLocation);
router.post('/driver/trips/:id/accepting', authorize('driver'), setTripAccepting);
router.post('/driver/trips/:id/cancel', authorize('driver'), cancelTrip);
router.post('/driver/trips/:id/complete', authorize('driver'), completeTrip);
router.get('/driver/trips/:id/bookings', authorize('driver'), listTripBookings);

/* ---- Driver: requests, trip steps, earnings ---- */
router.get('/driver/requests', authorize('driver'), listDriverRequests);
router.get('/driver/bookings', authorize('driver'), listDriverBookings);
router.get('/driver/bookings/:id', authorize('driver'), getDriverBooking);
router.get('/driver/bookings/:id/route', authorize('driver'), getDriverBookingRoute);
router.post('/driver/bookings/:id/accept', authorize('driver'), acceptBooking);
router.post('/driver/bookings/:id/reject', authorize('driver'), rejectBooking);
router.post('/driver/bookings/:id/en-route', authorize('driver'), markDriverEnRoute);
router.post('/driver/bookings/:id/arrived', authorize('driver'), markDriverArrived);
router.post('/driver/bookings/:id/onboard', authorize('driver'), markPassengerOnboard);
router.post('/driver/bookings/:id/start', authorize('driver'), startPassengerTrip);
router.post('/driver/bookings/:id/complete', authorize('driver'), completePassengerTrip);
router.post('/driver/bookings/:id/no-show', authorize('driver'), markPassengerNoShow);
router.get('/driver/earnings', authorize('driver'), getDriverEarnings);
router.post('/notifications/read', markTaxiNotificationsRead);

/* ---- System admin review ---- */
router.get('/admin/drivers', authorize('system_admin'), listDrivers);
router.patch('/admin/drivers/:id/review', authorize('system_admin'), reviewDriver);
router.get('/admin/vehicles', authorize('system_admin'), listVehicles);
router.patch('/admin/vehicles/:id/review', authorize('system_admin'), reviewVehicle);

export default router;
