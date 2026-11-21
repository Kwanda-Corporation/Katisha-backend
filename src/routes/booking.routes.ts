import { Router } from 'express';
import {
  createBooking, createGuestBooking, getUserBookings, getAgencyBookings, getBooking,
  trackBooking, trackBookingStatus, confirmBooking, rejectBooking, cancelBooking,
  issueBooking, markBookingSeen, markBookingReady,
  viewTicket, verifyTicket,
  getAgentBookings, getPickupAgentBookings,
  getTakenSeats, getBookingsByAgency,
  abandonBooking, getPaymentConfig, getPaymentOptions,
  getPendingMomoPayments, approveMomoPayment, rejectMomoPayment,
  markFailedPaymentPaid,
} from '../controllers/BookingController';
import { getSystemBookings, downloadSystemBookingsReport } from '../controllers/AdminBookingsController';
import { authenticate, authorize } from '../middlewares/auth';
import { sanitizeReferenceCode, sanitizeIdParam } from '../middlewares/validate';
import { uploadTicketImage } from '../middlewares/upload';

const router = Router();

// Guest booking (no auth required)
router.post('/guest', createGuestBooking);

// Payment configuration (no auth required — merchant code is public)
router.get('/payment-config', getPaymentConfig);
// Location-aware payment options (countries, providers, currencies).
router.get('/payment-options', getPaymentOptions);

// Authenticated routes
router.post('/', authenticate, createBooking);
router.get('/track/:referenceCode', sanitizeReferenceCode, trackBooking);
router.get('/track/:referenceCode/status', sanitizeReferenceCode, trackBookingStatus);
router.get('/verify/:referenceCode', sanitizeReferenceCode, verifyTicket);
router.get('/taken-seats', getTakenSeats);

router.get('/by-agency', authenticate, getBookingsByAgency);

// System admin: all bookings with filters + PDF export. Declared before the
// parameterized /:id routes so "admin" is never read as a booking id.
router.get('/admin/all', authenticate, authorize('system_admin'), getSystemBookings);
router.get('/admin/report.pdf', authenticate, authorize('system_admin'), downloadSystemBookingsReport);

// Authenticated routes — specific BEFORE parameterized
router.get('/', authenticate, getUserBookings);
router.get('/agency/all', authenticate, authorize('agency_admin', 'agent'), getAgencyBookings);
router.get('/agent/today', authenticate, authorize('agent'), getAgentBookings);
router.get('/pickup-agent/today', authenticate, authorize('pickup_agent'), getPickupAgentBookings);

// MoMo merchant-code payment review (system admin only). Payments made via
// the merchant code stay "processing" (pending) until reviewed here.
router.get('/payments/momo/pending', authenticate, authorize('system_admin'), getPendingMomoPayments);
router.patch('/:id/payment/approve', authenticate, authorize('system_admin'), sanitizeIdParam, approveMomoPayment);
router.patch('/:id/payment/reject', authenticate, authorize('system_admin'), sanitizeIdParam, rejectMomoPayment);
// Manual override for failed payments (any channel).
router.patch('/:id/payment/mark-paid', authenticate, authorize('system_admin'), sanitizeIdParam, markFailedPaymentPaid);

router.post('/:id/cancel', authenticate, sanitizeIdParam, cancelBooking);
router.post('/:id/abandon', authenticate, sanitizeIdParam, abandonBooking);

// Parameterized routes
router.get('/:id/ticket', authenticate, sanitizeIdParam, viewTicket);
router.get('/:id', authenticate, sanitizeIdParam, getBooking);
router.patch('/:id/confirm', authenticate, authorize('agent', 'agency_admin'), sanitizeIdParam, confirmBooking);
router.patch('/:id/issue', authenticate, authorize('agent', 'agency_admin'), sanitizeIdParam, issueBooking);
router.patch('/:id/seen', authenticate, authorize('agent', 'agency_admin'), sanitizeIdParam, markBookingSeen);
// Multipart: the physical-ticket photo is required proof of issue.
router.post('/:id/ready', authenticate, authorize('agent', 'agency_admin'), sanitizeIdParam, uploadTicketImage, markBookingReady);
router.patch('/:id/reject', authenticate, authorize('agent', 'agency_admin'), sanitizeIdParam, rejectBooking);

export default router;
