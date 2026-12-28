import fs from 'fs';
import path from 'path';
import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getMessaging, type Messaging, type MulticastMessage } from 'firebase-admin/messaging';
import { env } from '../config/env';
import User from '../models/User';
import { agentsForBooking } from '../utils/agentVisibility';

/**
 * Firebase Cloud Messaging fan-out.
 *
 * The app previously only received alerts while its Socket.IO connection was
 * open, which meant a backgrounded or closed app got nothing. Every relevant
 * socket event now also produces an FCM push, so the OS can wake the device and
 * display a notification even when Flutter is not running.
 *
 * Push is optional at runtime: when no service-account credentials are
 * configured (local development), the service logs a warning and becomes a
 * no-op instead of crashing the API.
 */

type PushPayload = {
  title: string;
  body: string;
  type?: string;
  entityId?: string;
  data?: Record<string, unknown>;
};

/**
 * Android channels created by the app (see notification_service_impl.dart).
 * These IDs must match exactly, otherwise Android cannot resolve the channel
 * and may drop the notification's sound/importance or fail to show it at all.
 */
const ANDROID_CHANNEL_ID = 'Katisha_booking_alerts_v2';
/** High-importance channel for taxi rider/driver alerts (arrival, chat, calls). */
const ANDROID_TAXI_CHANNEL_ID = 'Katisha_taxi_alerts_v1';
/** Loud, pinned channel used for alerts the field agent must act on. */
const ANDROID_AGENT_CHANNEL_ID = 'Katisha_agent_alerts_v3';
const ANDROID_ICON = 'ic_stat_katisha';
const BRAND_COLOR = '#1D4ED8';

/** Push types that must wake the recipient (field-agent action required). */
const ACTION_REQUIRED_TYPES = new Set(['new_booking', 'booking_paid', 'agent_reminder']);

let messaging: Messaging | null = null;

/**
 * Human-readable reason push is unavailable. Surfaced by `/health` so a
 * production deployment with a missing service account is obvious instead of
 * silently dropping every alert. Contains no secret material.
 */
let pushDisabledReason = 'not initialized';

/** Parses a service account from env vars, tolerating escaped newlines/base64. */
function loadServiceAccount(): ServiceAccount | null {
  const inline = env.firebase.serviceAccountJson?.trim();
  if (inline) {
    try {
      const json = inline.startsWith('{')
        ? inline
        : Buffer.from(inline, 'base64').toString('utf8');
      const parsed = JSON.parse(json) as ServiceAccount & { private_key?: string };
      // Secret managers frequently store the PEM key on one line.
      if (typeof parsed.private_key === 'string') {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      return parsed;
    } catch (err) {
      pushDisabledReason = 'FIREBASE_SERVICE_ACCOUNT_JSON could not be parsed';
      console.error('[Push] FIREBASE_SERVICE_ACCOUNT_JSON could not be parsed:', (err as Error).message);
      return null;
    }
  }

  const configuredFile = env.firebase.serviceAccountPath;
  if (configuredFile) {
    // Resolve relative paths from the server folder (src/ and dist/ both sit one
    // level below it), so `./service-account.json` works no matter which
    // directory the process was started from.
    const file = path.isAbsolute(configuredFile)
      ? configuredFile
      : path.resolve(__dirname, '../../', configuredFile);
    try {
      if (!fs.existsSync(file)) {
        pushDisabledReason = `service account file not found: ${file}`;
        console.warn(`[Push] Service account file not found: ${file}`);
        return null;
      }
      // A Docker bind mount whose source is missing is created as a directory.
      // Reading it throws EISDIR, which looks like a generic read failure; call
      // it out explicitly so `/health` points at the real cause.
      if (fs.statSync(file).isDirectory()) {
        pushDisabledReason = `service account path is a directory (Docker bind-mount placeholder): ${file}`;
        console.warn(`[Push] Service account path is a directory: ${file}`);
        return null;
      }
      try {
        fs.accessSync(file, fs.constants.R_OK);
      } catch {
        pushDisabledReason = `service account file is not readable by the API user: ${file}`;
        console.warn(`[Push] Service account file is not readable: ${file}`);
        return null;
      }
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as ServiceAccount & {
        private_key?: string;
      };
      if (typeof parsed.private_key === 'string') {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      return parsed;
    } catch (err) {
      pushDisabledReason = `service account file could not be read: ${(err as Error).message}`;
      console.error('[Push] Service account file could not be read:', (err as Error).message);
      return null;
    }
  }

  return null;
}

/** True when firebase-admin initialized and pushes can be delivered. */
export function isPushReady(): boolean {
  return messaging !== null;
}

/** Why push is disabled, or an empty string when it is ready. */
export function getPushDisabledReason(): string {
  return messaging !== null ? '' : pushDisabledReason;
}

/** Initializes firebase-admin once, at boot. Safe to call more than once. */
export function initPush(): void {
  if (messaging) return;

  const serviceAccount = loadServiceAccount();
  const useAdc = process.env.FIREBASE_USE_ADC === 'true';

  if (!serviceAccount && !useAdc) {
    if (pushDisabledReason === 'not initialized') {
      pushDisabledReason = 'firebase credentials not configured';
    }
    console.warn(
      '[Push] Firebase credentials are not configured - device push is disabled. ' +
        `(${pushDisabledReason}) ` +
        'Set FIREBASE_SERVICE_ACCOUNT_PATH (or FIREBASE_SERVICE_ACCOUNT_JSON) to enable it.',
    );
    return;
  }

  try {
    if (getApps().length === 0) {
      initializeApp({
        credential: serviceAccount ? cert(serviceAccount) : applicationDefault(),
        projectId: env.firebase.projectId || undefined,
      });
    }
    messaging = getMessaging();
    pushDisabledReason = '';
    console.log('[Push] Firebase Cloud Messaging ready');
  } catch (err) {
    pushDisabledReason = `initialization failed: ${(err as Error).message}`;
    console.error('[Push] Initialization failed:', (err as Error).message);
    messaging = null;
  }
}

function asString(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

/**
 * Sends one notification to every device registered for [userId].
 * Invalid/expired tokens reported by FCM are removed from the user document.
 */
export async function sendPushToUser(userId: string, payload: PushPayload): Promise<void> {
  if (!messaging || !userId) return;

  try {
    const user = await User.findById(userId).select('deviceTokens').lean();
    const rawTokens = (((user as any)?.deviceTokens ?? []) as Array<{ token?: unknown }>).map(
      (entry) => asString(entry?.token),
    );
    const tokens: string[] = Array.from(
      new Set<string>(rawTokens.filter((token) => token.length > 0)),
    );
    if (tokens.length === 0) return;

    const data: Record<string, string> = {};
    for (const [key, value] of Object.entries(payload.data ?? {})) {
      if (value !== undefined && value !== null) data[key] = asString(value);
    }
    // The Flutter handler reads these keys (title/body are optional there but
    // keeping them means data-only messages still render sensibly).
    data.title = payload.title;
    data.body = payload.body;
    if (payload.type) data.type = payload.type;
    if (payload.entityId) data.entity_id = payload.entityId;

    const actionRequired = ACTION_REQUIRED_TYPES.has(payload.type ?? '');
    const isTaxi = (payload.type ?? '').startsWith('taxi');
    const channelId = actionRequired
      ? ANDROID_AGENT_CHANNEL_ID
      : isTaxi
        ? ANDROID_TAXI_CHANNEL_ID
        : ANDROID_CHANNEL_ID;
    // Incoming-call invites are delivered data-only so the app's background
    // handler can show the CallKit incoming-call UI instead of a plain
    // notification banner (which would otherwise duplicate the call screen).
    const isCallInvite = payload.type === 'taxi_call_invite';
    const message: MulticastMessage = {
      tokens,
      ...(isCallInvite ? {} : { notification: { title: payload.title, body: payload.body } }),
      data,
      android: {
        priority: 'high',
        ...(isCallInvite
          ? { ttl: 30_000 }
          : {
              notification: {
                channelId,
                icon: ANDROID_ICON,
                color: BRAND_COLOR,
                sound: 'default',
                defaultSound: true,
                defaultVibrateTimings: true,
              },
            }),
      },
      apns: {
        headers: {
          // Time-sensitive wakes the lock screen for agent alarms.
          'apns-priority': '10',
          ...(actionRequired || isCallInvite ? { 'apns-push-type': 'alert' } : {}),
        },
        payload: {
          aps: isCallInvite
            ? {
                alert: { title: payload.title, body: payload.body },
                sound: 'default',
                'content-available': 1,
                'interruption-level': 'time-sensitive',
              }
            : {
                sound: 'default',
                badge: 1,
                'content-available': 1,
                'interruption-level': actionRequired ? 'time-sensitive' : 'active',
              },
        },
      },
    };

    const response = await messaging.sendEachForMulticast(message);

    const invalidTokens: string[] = [];
    response.responses.forEach((result, index) => {
      if (result.success) return;
      const code = result.error?.code ?? '';
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token' ||
        code === 'messaging/invalid-argument'
      ) {
        invalidTokens.push(tokens[index]);
      } else {
        console.warn(`[Push] Delivery failed (${code || 'unknown'}): ${result.error?.message ?? ''}`);
      }
    });

    if (invalidTokens.length > 0) {
      await User.updateOne(
        { _id: userId },
        { $pull: { deviceTokens: { token: { $in: invalidTokens } } } },
      );
    }
  } catch (err) {
    // Push must never break the request that triggered it.
    console.warn('[Push] send failed:', (err as Error).message);
  }
}

/** Builds the user-facing notification for a socket event, or null to skip. */
function buildPayload(event: string, data: any): PushPayload | null {
  const reference = asString(data?.referenceCode);
  const suffix = reference ? ` ${reference}` : '';
  const bookingId = asString(data?.bookingId ?? data?.booking?._id);
  const baseData = {
    bookingId,
    referenceCode: reference,
  };

  switch (event) {
    case 'new_booking': {
      const origin = asString(data?.origin ?? data?.booking?.origin);
      const destination = asString(data?.destination ?? data?.booking?.destination);
      const message = asString(data?.message);
      const body =
        message ||
        (origin && destination
          ? `${origin} to ${destination}`
          : 'A new booking is waiting for you.');
      return {
        title: `New booking${suffix}`,
        body,
        type: 'new_booking',
        entityId: bookingId,
        data: baseData,
      };
    }

    case 'ticket_uploaded':
      return {
        title: `Your ticket${suffix} is ready`,
        body: 'Your physical ticket has been issued. Open the app to view the photo proof.',
        type: 'ticket_uploaded',
        entityId: bookingId,
        data: baseData,
      };

    // ── Field-agent alerts ────────────────────────────────────────────────
    // A paid booking is the agent's cue to issue the physical ticket and
    // capture its photo; a closed one means they must not issue it at all.
    case 'booking_paid': {
      const origin = asString(data?.origin);
      const destination = asString(data?.destination);
      const route = origin && destination ? ` (${origin} → ${destination})` : '';
      return {
        title: `Booking${suffix} paid`,
        body: `Booking${suffix}${route} has been paid. Issue the physical ticket and upload its photo.`,
        type: 'booking_paid',
        entityId: bookingId,
        data: baseData,
      };
    }

    case 'agent_reminder': {
      const stage = asString(data?.stage);
      return {
        title: `Booking${suffix} needs attention`,
        body:
          asString(data?.message) ||
          (stage === 'no_photo'
            ? 'The ticket photo is still missing after 24 hours. Capture it now.'
            : 'You have not confirmed this booking after 24 hours. Open it now.'),
        type: 'agent_reminder',
        entityId: bookingId,
        data: { ...baseData, stage },
      };
    }

    case 'booking_closed': {
      const status = asString(data?.status).toLowerCase();
      const rejected = status === 'rejected';
      const reason = asString(data?.reason);
      return {
        title: `Booking${suffix} ${rejected ? 'rejected' : 'cancelled'}`,
        body:
          `Booking${suffix} was ${rejected ? 'rejected' : 'cancelled'}.` +
          `${reason ? ` Reason: ${reason}` : ''} Do not issue a ticket for it.`,
        type: 'booking_closed',
        entityId: bookingId,
        data: { ...baseData, status, reason },
      };
    }

    case 'booking_status': {
      const status = asString(data?.status).toLowerCase();
      // 'issued' is immediately followed by ticket_uploaded, which carries the
      // actionable message. Skipping it avoids two pushes for one event.
      if (status === 'issued') return null;

      const [title, body] = ((): [string, string] => {
        switch (status) {
          case 'confirmed':
            return ['Booking confirmed', `Your booking${suffix} is confirmed and paid.`];
          case 'cancelled':
            return ['Booking cancelled', `Your booking${suffix} has been cancelled.`];
          case 'rejected':
            return ['Booking rejected', `Your booking${suffix} was rejected. Open the app for details.`];
          case 'failed':
            return ['Payment failed', 'We could not confirm your payment. Please try again.'];
          default:
            return ['Booking update', 'There is an update on your booking.'];
        }
      })();

      return {
        title,
        body,
        type: 'booking_status',
        entityId: bookingId,
        data: { ...baseData, status },
      };
    }

    case 'payment:confirmed':
      return {
        title: 'Payment confirmed',
        body: `Your payment${suffix} was received and your ticket is ready.`,
        type: 'payment',
        entityId: bookingId,
        data: baseData,
      };

    case 'payment:failed':
      return {
        title: 'Payment failed',
        body: 'We could not confirm your payment. Please try again.',
        type: 'payment',
        entityId: bookingId,
        data: baseData,
      };

    case 'notification': {
      const body = asString(data?.body ?? data?.message);
      if (!body) return null;
      return {
        title: asString(data?.title) || 'Katisha',
        body,
        type: asString(data?.type) || 'notification',
        entityId: bookingId,
        data: { ...baseData, ...(data && typeof data === 'object' ? data : {}) },
      };
    }

    case 'taxi:message': {
      const bookingId = asString(data?.bookingId);
      const text = asString(data?.text ?? data?.message);
      const senderRole = asString(data?.senderRole);
      const senderName = asString(data?.senderName);
      const fallbackTitle =
        senderRole === 'driver' ? 'New message from your driver' : 'New message from your passenger';
      return {
        title: asString(data?.title) || (senderName ? `New message from ${senderName}` : fallbackTitle),
        body: text || 'You have a new message',
        type: 'taxi_message',
        entityId: bookingId || undefined,
        data: { ...(data && typeof data === 'object' ? data : {}), bookingId, type: 'taxi_message' },
      };
    }

    default: {
      // Taxi alerts: title/body are produced by TaxiNotificationService.
      if (event.startsWith('taxi_')) {
        const body = asString(data?.message);
        if (!body) return null;
        const bookingId = asString(data?.bookingId);
        const tripId = asString(data?.tripId);
        return {
          title: asString(data?.title) || 'Katisha Taxi',
          body,
          type: event,
          entityId: bookingId || tripId || undefined,
          data: {
            ...(data && typeof data === 'object' ? data : {}),
            bookingId,
            tripId,
          },
        };
      }
      return null;
    }
  }
}

/**
 * Fire-and-forget push for a real-time event. Called from the socket service
 * so every existing `emitToUser` keeps working unchanged and gains a push.
 */
export function pushForUserEvent(userId: string, event: string, data: any): void {
  if (!messaging) return;
  const payload = buildPayload(event, data);
  if (!payload) return;
  void sendPushToUser(userId, payload);
}

/**
 * Pushes an event to every agent who can see the given agency's bookings. Used
 * for agency-room events (e.g. `new_booking`), which otherwise only reach apps
 * that have an open socket. With FCM the phone is woken even when the app is
 * backgrounded or closed.
 */
export async function pushToAgencyAgents(
  agencyId: string,
  event: string,
  data: any,
): Promise<void> {
  if (!messaging || !agencyId) return;
  const payload = buildPayload(event, data);
  if (!payload) return;

  try {
    const agents = await agentsForBooking(agencyId);
    await Promise.all(
      agents.map((agent) => sendPushToUser(String(agent._id), payload)),
    );
  } catch (err) {
    // Push must never break the request that triggered it.
    console.warn('[Push] agency fan-out failed:', (err as Error).message);
  }
}
