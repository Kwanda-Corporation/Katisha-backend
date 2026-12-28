import Booking from '../models/Booking';
import Payment from '../models/Payment';
import Ticket from '../models/Ticket';
import { paymentService } from './PaymentService';
import { emitToUser, emitPaymentStatus } from './SocketService';
import { env } from '../config/env';
import { issueTicketForBooking } from '../controllers/BookingController';
import { notifyAgentsBookingPaid } from './AgentNotifier';
import { reverseCommission } from './CommissionService';
import { captureCommissionAndSettle } from './PayoutCommissionService';

// Safety-net interval. pawaPay callbacks are the primary, instant mechanism
// (they fire the moment a deposit reaches a final status); this sweeper only
// catches missed callbacks / closed-tab cases, so a fast-but-modest cadence is
// plenty and avoids hammering pawaPay while a payment is pending.
const VERIFY_INTERVAL_MS = 3 * 1000;

let verifierTimer: ReturnType<typeof setInterval> | null = null;
let sweeping = false;

export type DepositFinalizeResult = 'paid' | 'failed' | 'processing' | null;

/**
 * Apply an authoritative pawaPay deposit status to a booking + payment pair.
 * Shared by the polling sweeper (status from Check Deposit Status) and the
 * pawaPay callback webhook (status pushed to us the moment it finalizes).
 * Idempotent: no-ops once the booking is no longer 'processing'.
 */
export async function applyDepositStatus(booking: any, payment: any, status: string): Promise<DepositFinalizeResult> {
  if (booking.paymentStatus !== 'processing') return null;

  if (status === 'COMPLETED') {
    booking.paymentStatus = 'paid';
    payment.status = 'paid';
    payment.transactionId = payment.transactionId || `PAY-${Date.now()}`;
    await Promise.all([booking.save(), payment.save()]);

    // Verified money -> credit the referring promoter and pay them out. Never
    // block the payment on this: a commission failure must not turn a paid
    // booking into an error.
    try {
      await captureCommissionAndSettle({ bookingId: booking._id, source: 'deposit_verify' });
    } catch (commissionErr: any) {
      console.error('[DepositVerify] Commission capture failed:', commissionErr?.message || commissionErr);
    }

    const existingTicket = await Ticket.findOne({ booking: booking._id });
    if (!existingTicket) {
      try {
        await issueTicketForBooking(booking, payment);
      } catch (ticketErr) {
        console.error('[DepositVerify] Ticket generation failed:', ticketErr);
      }
    }

    // The field agent can only work on a booking once it is paid: tell them to
    // issue the physical ticket and capture the mandatory photo.
    await notifyAgentsBookingPaid(booking);

    if (booking.user) {
      emitPaymentStatus(booking.user.toString(), {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'confirmed',
      });
    }
    return 'paid';
  }

  if (['FAILED', 'REJECTED', 'EXPIRED', 'NOT_FOUND'].includes(status)) {
    booking.paymentStatus = 'failed';
    payment.status = 'failed';
    booking.status = 'cancelled';
    await Promise.all([booking.save(), payment.save()]);

    // A failed deposit earns nothing; retract any commission already credited.
    try {
      await reverseCommission({ bookingId: booking._id, reason: `deposit_${status.toLowerCase()}` });
    } catch (commissionErr: any) {
      console.error('[DepositVerify] Commission reversal failed:', commissionErr?.message || commissionErr);
    }

    if (booking.user) {
      emitPaymentStatus(booking.user.toString(), {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'failed',
      });
    }
    return 'failed';
  }

  return 'processing';
}

/**
 * Resolve a deposit status pushed by the pawaPay callback to the matching
 * booking + payment and apply it. Returns 'paid' | 'failed' | 'processing' |
 * 'unknown' (no matching deposit found) | null (already finalized).
 */
export async function applyCallbackStatus(
  depositId: string,
  status: string,
): Promise<DepositFinalizeResult | 'unknown'> {
  const payment = await Payment.findOne({ depositId });
  if (!payment) return 'unknown';

  // Taxi collections settle on the TaxiBooking/TaxiPayment pair instead of Booking.
  if (payment.taxiBooking) {
    const { applyTaxiDepositStatus } = await import('./TaxiPaymentService');
    return applyTaxiDepositStatus(payment, status);
  }

  if (!payment.booking) return 'unknown';
  const booking = await Booking.findById(payment.booking);
  if (!booking) return 'unknown';

  return applyDepositStatus(booking, payment, status);
}

/**
 * Finalize a single booking whose deposit is still 'processing' by polling
 * pawaPay's Check Deposit Status. Mirrors the callback path so success/failure
 * is detected even if a callback is missed or the customer closes the tab.
 */
export async function verifyAndFinalize(booking: any): Promise<DepositFinalizeResult> {
  if (env.paymentEnv === 'development') return null;
  if (booking.paymentStatus !== 'processing') return null;

  const payment = await Payment.findOne({ booking: booking._id, depositId: { $exists: true, $ne: '' } });
  if (!payment?.depositId) return null;

  const { status } = await paymentService.verifyCollection(payment.depositId);
  return applyDepositStatus(booking, payment, status);
}

async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    const processing = await Booking.find({
      paymentStatus: 'processing',
      paymentRef: { $exists: true, $nin: [null, ''] },
    }).select('_id referenceCode paymentStatus status user').limit(50);

    if (processing.length === 0) return;
    console.log(`[DepositVerify] Sweeping ${processing.length} processing booking(s)...`);

    for (const booking of processing) {
      try {
        await verifyAndFinalize(booking);
      } catch (error: any) {
        console.warn(`[DepositVerify] Failed for ${booking.referenceCode}:`, error?.message || error);
      }
    }
  } catch (error: any) {
    console.error('[DepositVerify] Sweep error:', error);
  } finally {
    sweeping = false;
  }
}

export function startDepositVerifier() {
  if (verifierTimer) return;
  console.log(`[DepositVerify] Polling pawaPay every ${VERIFY_INTERVAL_MS / 1000}s for processing deposits.`);
  verifierTimer = setInterval(() => void sweep(), VERIFY_INTERVAL_MS);
  sweep().catch((e) => console.error('[DepositVerify] Initial sweep error:', e));
}

export function stopDepositVerifier() {
  if (verifierTimer) {
    clearInterval(verifierTimer);
    verifierTimer = null;
  }
}
