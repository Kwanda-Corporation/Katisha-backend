import { Router } from 'express';
import {
  createBooking, createGuestBooking, getUserBookings, getAgencyBookings, getBooking,
  trackBooking, confirmBooking, rejectBooking, cancelBooking,
  issueBooking,
  viewTicket, verifyTicket,
  getAgentBookings, getPickupAgentBookings,
  getTakenSeats, getBookingsByAgency,
  abandonBooking, getPaymentConfig,
  getPendingMomoPayments, approveMomoPayment, rejectMomoPayment,
} from '../controllers/BookingController';
import { authenticate, authorize } from '../middlewares/auth';

const router = Router();

// Guest booking (no auth required)
router.post('/guest', createGuestBooking);

// Payment configuration (no auth required — merchant code is public)
router.get('/payment-config', getPaymentConfig);

// Authenticated routes
router.post('/', authenticate, createBooking);
router.get('/track/:referenceCode', trackBooking);
router.get('/verify/:referenceCode', verifyTicket);
router.get('/taken-seats', getTakenSeats);

router.get('/by-agency', authenticate, getBookingsByAgency);

// Authenticated routes — specific BEFORE parameterized
router.get('/', authenticate, getUserBookings);
router.get('/agency/all', authenticate, authorize('agency_admin', 'agent'), getAgencyBookings);
router.get('/agent/today', authenticate, authorize('agent'), getAgentBookings);
router.get('/pickup-agent/today', authenticate, authorize('pickup_agent'), getPickupAgentBookings);

// MoMo merchant-code payment review (system admin only). Payments made via
// the merchant code stay "processing" (pending) until reviewed here.
router.get('/payments/momo/pending', authenticate, authorize('system_admin'), getPendingMomoPayments);
router.patch('/:id/payment/approve', authenticate, authorize('system_admin'), approveMomoPayment);
router.patch('/:id/payment/reject', authenticate, authorize('system_admin'), rejectMomoPayment);

router.post('/:id/cancel', authenticate, cancelBooking);
router.post('/:id/abandon', authenticate, abandonBooking);

// Parameterized routes
router.get('/:id/ticket', authenticate, viewTicket);
router.get('/:id', authenticate, getBooking);
router.patch('/:id/confirm', authenticate, authorize('agent', 'agency_admin'), confirmBooking);
router.patch('/:id/issue', authenticate, authorize('agent', 'agency_admin'), issueBooking);
router.patch('/:id/reject', authenticate, authorize('agent', 'agency_admin'), rejectBooking);

export default router;
