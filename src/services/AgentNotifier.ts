import Booking from '../models/Booking';
import Notification from '../models/Notification';
import { agentsForBooking } from '../utils/agentVisibility';
import { emitToUser } from './SocketService';

/**
 * Field-agent alerts for actions the agent has to take at the counter.
 *
 * `new_booking` covers the request arriving, but a booking that becomes paid is
 * the one the agent can actually work on: the physical ticket has to be issued
 * and photographed. Cancellations and rejections matter too — the agent must
 * not issue a ticket for a booking that has just been closed.
 *
 * Every helper is best-effort: a notification failure must never break the
 * booking/payment request that triggered it.
 */

function agencyIdOf(booking: any): string {
  const agency = booking?.agency;
  const id = agency && typeof agency === 'object' && agency._id ? agency._id : agency;
  return id ? String(id) : '';
}

function routeLabel(booking: any): string {
  const origin = String(booking?.origin ?? '').trim();
  const destination = String(booking?.destination ?? '').trim();
  if (!origin || !destination) return '';
  return `${origin} → ${destination}`;
}

async function agentsFor(booking: any): Promise<any[]> {
  const agencyId = agencyIdOf(booking);
  if (!agencyId) return [];
  return agentsForBooking(agencyId);
}

/**
 * Tells every agent who can see this booking that it is paid and ready to be
 * issued. Idempotent: payment confirmation can be reached from the deposit
 * webhook, the polling sweeper, the track endpoints and the admin approvals,
 * and the agent must only be pinged once per booking.
 */
export async function notifyAgentsBookingPaid(booking: any): Promise<void> {
  try {
    if (!booking || booking.paymentStatus !== 'paid') return;

    // Stamp the moment the booking became actionable. The 24h escalation
    // reminders measure from here, not from creation (a booking can be created
    // days before it is paid).
    if (!booking.paidAt) {
      booking.paidAt = new Date();
      await Booking.findByIdAndUpdate(booking._id, {
        paidAt: booking.paidAt,
      }).catch(() => {});
    }

    const agents = await agentsFor(booking);
    if (agents.length === 0) return;

    const reference = String(booking.referenceCode ?? '');
    const route = routeLabel(booking);
    const message =
      `Booking ${reference}${route ? ` (${route})` : ''} has been paid. ` +
      'Issue the physical ticket and upload its photo.';

    for (const agent of agents) {
      const alreadySent = await Notification.exists({
        user: agent._id,
        booking: booking._id,
        type: 'booking_paid',
      });
      if (alreadySent) continue;

      await Notification.create({
        user: agent._id,
        booking: booking._id,
        type: 'booking_paid',
        title: 'Booking paid',
        message,
        metadata: {
          bookingId: booking._id,
          referenceCode: reference,
          travelDate: booking.travelDate,
          travelTime: booking.travelTime,
        },
      });

      emitToUser(agent._id.toString(), 'booking_paid', {
        bookingId: String(booking._id),
        referenceCode: reference,
        origin: booking.origin,
        destination: booking.destination,
        travelDate: booking.travelDate,
        travelTime: booking.travelTime,
        message,
      });
    }
  } catch (err) {
    console.warn('Agent paid notification failed:', err);
  }
}

/**
 * Tells the agents that a booking they may have been preparing to issue has
 * been cancelled by the passenger or rejected by the agency.
 */
export async function notifyAgentsBookingClosed(
  booking: any,
  status: 'cancelled' | 'rejected',
  reason?: string,
): Promise<void> {
  try {
    if (!booking) return;

    const agents = await agentsFor(booking);
    if (agents.length === 0) return;

    const reference = String(booking.referenceCode ?? '');
    const route = routeLabel(booking);
    const action = status === 'cancelled' ? 'cancelled' : 'rejected';
    const detail = reason ? ` Reason: ${reason}` : '';
    const message =
      `Booking ${reference}${route ? ` (${route})` : ''} was ${action}.` +
      `${detail} Do not issue a ticket for it.`;

    for (const agent of agents) {
      const alreadySent = await Notification.exists({
        user: agent._id,
        booking: booking._id,
        type: 'booking_closed',
      });
      if (alreadySent) continue;

      await Notification.create({
        user: agent._id,
        booking: booking._id,
        type: 'booking_closed',
        title: `Booking ${action}`,
        message,
        metadata: { bookingId: booking._id, referenceCode: reference, status, reason },
      });

      emitToUser(agent._id.toString(), 'booking_closed', {
        bookingId: String(booking._id),
        referenceCode: reference,
        origin: booking.origin,
        destination: booking.destination,
        status,
        reason,
        message,
      });
    }
  } catch (err) {
    console.warn('Agent booking-closed notification failed:', err);
  }
}
