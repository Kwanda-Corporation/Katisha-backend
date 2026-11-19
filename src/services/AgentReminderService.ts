import Booking from '../models/Booking';
import Notification from '../models/Notification';
import { agentsForBooking } from '../utils/agentVisibility';
import { emitToUser } from './SocketService';

/**
 * Escalation alarms for bookings the field agent has ignored for a day.
 *
 * Two stages:
 *  1. `not_seen`  – the booking was paid 24h ago and the agent never confirmed
 *     "I have seen it".
 *  2. `no_photo`  – the agent saw the booking, but 24h have passed without the
 *     mandatory photo of the physical ticket.
 *
 * Runs on the server (not on the phone) so the alarm still fires when the
 * agent's app was never opened. Each stage is pushed at most once per 24h per
 * booking, and is deduplicated in the notifications collection.
 */

const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 2 * 60 * 1000;
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

let timer: ReturnType<typeof setInterval> | null = null;
let initialTimer: ReturnType<typeof setTimeout> | null = null;
let running = false;

function cutoff(): Date {
  return new Date(Date.now() - STALE_AFTER_MS);
}

async function remind(
  stage: 'not_seen' | 'no_photo',
  booking: any,
): Promise<void> {
  const agencyId = booking.agency?._id || booking.agency;
  if (!agencyId) return;

  const agents = await agentsForBooking(agencyId);
  if (agents.length === 0) return;

  // Once an agent has confirmed the booking, only that agent can upload the
  // ticket photo (the booking is hidden from everybody else). Remind the owner
  // alone so colleagues are not pinged about a booking they cannot open. An
  // agency admin who claimed it through the dashboard is not in the agent list,
  // in which case the agency's agents remain the fallback audience.
  const ownerId = booking.agentSeenBy ? String(booking.agentSeenBy) : '';
  const owned = ownerId
    ? agents.filter((agent) => String(agent._id) === ownerId)
    : [];
  const audience = owned.length > 0 ? owned : agents;

  const reference = String(booking.referenceCode ?? '');
  const route =
    booking.origin && booking.destination
      ? `${booking.origin} → ${booking.destination}`
      : '';
  const message =
    stage === 'not_seen'
      ? `Booking ${reference}${route ? ` (${route})` : ''} has been waiting for over 24 hours. Confirm you have seen it.`
      : `Booking ${reference}${route ? ` (${route})` : ''} was seen over 24 hours ago but its ticket photo is still missing. Capture it now.`;

  for (const agent of audience) {
    const alreadySent = await Notification.exists({
      user: agent._id,
      booking: booking._id,
      type: 'agent_reminder',
      'metadata.stage': stage,
      createdAt: { $gte: cutoff() },
    });
    if (alreadySent) continue;

    await Notification.create({
      user: agent._id,
      booking: booking._id,
      type: 'agent_reminder',
      title: 'Booking needs attention',
      message,
      metadata: {
        bookingId: booking._id,
        referenceCode: reference,
        stage,
        travelDate: booking.travelDate,
        travelTime: booking.travelTime,
      },
    });

    emitToUser(agent._id.toString(), 'agent_reminder', {
      bookingId: String(booking._id),
      referenceCode: reference,
      origin: booking.origin,
      destination: booking.destination,
      stage,
      message,
    });
  }
}

async function sweep(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const stale = cutoff();

    // 1) Paid 24h ago and still never acknowledged by an agent.
    const unseen = await Booking.find({
      paymentStatus: 'paid',
      status: 'confirmed',
      agentSeen: false,
      travelDate: { $gte: new Date() },
      $or: [
        { paidAt: { $lte: stale } },
        { paidAt: { $exists: false }, createdAt: { $lte: stale } },
      ],
    })
      .select('_id referenceCode origin destination travelDate travelTime agency createdAt paidAt agentSeen agentSeenAt')
      .limit(100);

    for (const booking of unseen) {
      try {
        await remind('not_seen', booking);
      } catch (err: any) {
        console.warn(
          `[AgentReminder] not_seen failed for ${booking.referenceCode}:`,
          err?.message || err,
        );
      }
    }

    // 2) Acknowledged, but still no photo of the physical ticket.
    const noPhoto = await Booking.find({
      paymentStatus: 'paid',
      status: 'confirmed',
      agentSeen: true,
      travelDate: { $gte: new Date() },
      $and: [
        {
          $or: [
            { ticketProofImage: { $exists: false } },
            { ticketProofImage: null },
            { ticketProofImage: '' },
          ],
        },
        {
          $or: [
            { agentSeenAt: { $lte: stale } },
            {
              agentSeenAt: { $exists: false },
              paidAt: { $lte: stale },
            },
            {
              agentSeenAt: { $exists: false },
              paidAt: { $exists: false },
              createdAt: { $lte: stale },
            },
          ],
        },
      ],
    })
      .select('_id referenceCode origin destination travelDate travelTime agency createdAt paidAt agentSeen agentSeenAt agentSeenBy')
      .limit(100);

    for (const booking of noPhoto) {
      try {
        await remind('no_photo', booking);
      } catch (err: any) {
        console.warn(
          `[AgentReminder] no_photo failed for ${booking.referenceCode}:`,
          err?.message || err,
        );
      }
    }

    if (unseen.length > 0 || noPhoto.length > 0) {
      console.log(
        `[AgentReminder] Checked ${unseen.length} unseen and ${noPhoto.length} missing-photo booking(s).`,
      );
    }
  } catch (error: any) {
    console.error('[AgentReminder] Sweep error:', error?.message || error);
  } finally {
    running = false;
  }
}

export function startAgentReminderService(): void {
  if (timer) return;
  console.log(
    `[AgentReminder] Checking every ${CHECK_INTERVAL_MS / 60000} min for bookings ignored for 24h.`,
  );
  initialTimer = setTimeout(() => void sweep(), FIRST_CHECK_DELAY_MS);
  timer = setInterval(() => void sweep(), CHECK_INTERVAL_MS);
}

export function stopAgentReminderService(): void {
  if (initialTimer) {
    clearTimeout(initialTimer);
    initialTimer = null;
  }
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
