import fs from 'fs';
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

/** Android channel created by the app (see notification_service_impl.dart). */
const ANDROID_CHANNEL_ID = 'Katisha_booking_alerts_v2';
const ANDROID_ICON = 'ic_stat_katisha';
const BRAND_COLOR = '#1D4ED8';

let messaging: Messaging | null = null;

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
      console.error('[Push] FIREBASE_SERVICE_ACCOUNT_JSON could not be parsed:', (err as Error).message);
      return null;
    }
  }

  const file = env.firebase.serviceAccountPath;
  if (file) {
    try {
      if (!fs.existsSync(file)) {
        console.warn(`[Push] Service account file not found: ${file}`);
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
      console.error('[Push] Service account file could not be read:', (err as Error).message);
      return null;
    }
  }

  return null;
}

/** Initializes firebase-admin once, at boot. Safe to call more than once. */
export function initPush(): void {
  if (messaging) return;

  const serviceAccount = loadServiceAccount();
  const useAdc = process.env.FIREBASE_USE_ADC === 'true';

  if (!serviceAccount && !useAdc) {
    console.warn(
      '[Push] Firebase credentials are not configured - device push is disabled. ' +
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
    console.log('[Push] Firebase Cloud Messaging ready');
  } catch (err) {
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

    const message: MulticastMessage = {
      tokens,
      notification: { title: payload.title, body: payload.body },
      data,
      android: {
        priority: 'high',
        notification: {
          channelId: ANDROID_CHANNEL_ID,
          icon: ANDROID_ICON,
          color: BRAND_COLOR,
          sound: 'default',
          defaultSound: true,
          defaultVibrateTimings: true,
        },
      },
      apns: {
        headers: {
          'apns-priority': '10',
        },
        payload: {
          aps: {
            sound: 'default',
            badge: 1,
            'content-available': 1,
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

    default:
      return null;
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
