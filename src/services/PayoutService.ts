import crypto from 'crypto';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import Booking from '../models/Booking';
import PayoutBatch from '../models/PayoutBatch';
import PayoutPin, { PAYOUT_PIN_KEY } from '../models/PayoutPin';
import AuditLog from '../models/AuditLog';
import { env } from '../config/env';
import { decryptSecret, encryptSecret } from '../utils/secretCrypto';
import { paymentService } from './PaymentService';

export interface PayoutRunResult {
  ran: boolean;
  reason?: string;
  batchId?: string;
  payoutId?: string;
  bookingCount?: number;
  totalAmount?: number;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  measuredFee?: number;
  /** Bookings the admin ticked that are not payable. Nothing was sent. */
  rejectedBookingIds?: string[];
}

/** Bookings are only payable once the money is in and the trip is live. */
const PAYABLE_BOOKING_FILTER = {
  payoutStatus: 'pending_disbursement',
  paymentStatus: 'paid',
  status: { $in: ['confirmed', 'issued'] },
} as const;

/** Upper bound on one payout, to keep the request and the pawaPay call sane. */
const MAX_BOOKINGS_PER_PAYOUT = 500;

export function normalizePayoutPhone(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const clean = input.trim().replace(/[\s()-]/g, '');
  return /^\+?[0-9]{9,15}$/.test(clean) ? clean : null;
}

/**
 * Decrypted PIN held in memory. The PIN lives encrypted in the database; this
 * cache lets verification stay synchronous and constant-time. It is hydrated at
 * boot and refreshed whenever the PIN is set. When no DB PIN exists we fall back
 * to the `PAYOUT_PIN` environment variable so older deployments keep working.
 */
let cachedPayoutPin: string | null = null;

function currentPayoutPin(): string {
  return cachedPayoutPin || env.payoutPin;
}

/** Load the encrypted payout PIN from the database into memory (called at boot). */
export async function loadPayoutPin(): Promise<void> {
  try {
    const record = await PayoutPin.findOne({ key: PAYOUT_PIN_KEY }).lean();
    if (record?.encryptedPin) {
      const decrypted = decryptSecret(record.encryptedPin);
      if (decrypted) {
        cachedPayoutPin = decrypted;
        return;
      }
      console.error('[Payout] Stored payout PIN could not be decrypted; falling back to PAYOUT_PIN env.');
    }
  } catch (error: any) {
    console.error('[Payout] Failed to load payout PIN from database:', error?.message || error);
  }
}

/**
 * Encrypt and persist a new payout PIN, then refresh the in-memory copy so the
 * change takes effect immediately without a restart.
 */
export async function savePayoutPin(params: {
  pin: string;
  setBy?: mongoose.Types.ObjectId;
  setByLabel?: string;
}): Promise<void> {
  const encryptedPin = encryptSecret(params.pin);
  await PayoutPin.findOneAndUpdate(
    { key: PAYOUT_PIN_KEY },
    {
      $set: {
        encryptedPin,
        setBy: params.setBy,
        setByLabel: params.setByLabel,
        lastSetAt: new Date(),
      },
      $setOnInsert: { key: PAYOUT_PIN_KEY },
    },
    { upsert: true, new: true }
  );
  cachedPayoutPin = params.pin;
}

/**
 * Constant-time comparison against the configured payout PIN.
 *
 * This is the only thing standing between a hijacked admin session and a real
 * disbursement, so it must not leak the PIN through response timing or through
 * a `===` short-circuit. Returns false when no PIN is configured, which makes
 * an unconfigured deployment fail closed rather than pay out.
 */
export function verifyPayoutPin(pin: unknown): boolean {
  const expected = currentPayoutPin();
  if (!expected) return false;
  if (typeof pin !== 'string' || pin.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(pin, 'utf8'), Buffer.from(expected, 'utf8'));
}

export function isPayoutConfigured(): boolean {
  return Boolean(currentPayoutPin());
}

/** Pending disbursements an admin can tick, newest first. */
export async function listPayableBookings(limit = 200) {
  return Booking.find(PAYABLE_BOOKING_FILTER)
    .select('_id referenceCode travelDate seats payoutAmount agencyAmount agency createdAt')
    .sort({ createdAt: -1 })
    .limit(Math.min(limit, MAX_BOOKINGS_PER_PAYOUT))
    .populate('agency', 'name')
    .lean();
}

export interface ManualPayoutInput {
  bookingIds: string[];
  phoneNumber: string;
  requestedBy: mongoose.Types.ObjectId;
  requestedByLabel?: string;
  ip?: string;
  userAgent?: string;
}

/**
 * Pay out exactly the bookings the admin selected, to the phone number they
 * typed, for the amount those bookings actually owe.
 *
 * Deliberately NOT a "pay everything pending" sweep: the caller must name the
 * bookings, and a booking that has already been disbursed (or is not payable)
 * aborts the whole payout rather than being silently dropped. Silent drops are
 * how agencies end up paid twice or not at all with no trace.
 */
export async function createManualPayout(input: ManualPayoutInput): Promise<PayoutRunResult> {
  const phone = normalizePayoutPhone(input.phoneNumber);
  if (!phone) {
    return { ran: false, reason: 'A valid payout phone number is required' };
  }

  const uniqueIds = [...new Set((input.bookingIds || []).map(String))];
  if (uniqueIds.length === 0) {
    return { ran: false, reason: 'Select at least one booking to pay out' };
  }
  if (uniqueIds.length > MAX_BOOKINGS_PER_PAYOUT) {
    return { ran: false, reason: `Too many bookings selected (max ${MAX_BOOKINGS_PER_PAYOUT})` };
  }
  if (uniqueIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
    return { ran: false, reason: 'One or more selected bookings are invalid' };
  }
  const objectIds = uniqueIds.map((id) => new mongoose.Types.ObjectId(id));

  const selected = await Booking.find({ _id: { $in: objectIds } })
    .select('_id referenceCode payoutStatus paymentStatus status payoutAmount')
    .lean();

  const payable = selected.filter((b) =>
    b.payoutStatus === PAYABLE_BOOKING_FILTER.payoutStatus &&
    b.paymentStatus === PAYABLE_BOOKING_FILTER.paymentStatus &&
    PAYABLE_BOOKING_FILTER.status.$in.includes(b.status as any),
  );
  const payableIds = new Set(payable.map((b) => String(b._id)));

  if (payable.length !== objectIds.length) {
    const rejected = objectIds.filter((id) => !payableIds.has(String(id))).map(String);
    return {
      ran: false,
      reason: 'Some selected bookings are not payable (already paid out, unpaid, or not confirmed). Nothing was sent.',
      bookingCount: objectIds.length,
      rejectedBookingIds: rejected,
    };
  }

  const totalAmount = Math.round(payable.reduce((sum, b) => sum + (Number(b.payoutAmount) || 0), 0));
  if (totalAmount <= 0) {
    return { ran: false, reason: 'Selected bookings have a zero payout amount', bookingCount: payable.length };
  }

  const balanceBefore = await paymentService.getWalletBalance('RWA');
  if (balanceBefore !== null && balanceBefore < totalAmount) {
    const batchId = uuidv4();
    await PayoutBatch.create({
      batchId,
      totalAmount,
      bookingCount: payable.length,
      bookingIds: objectIds,
      phoneNumber: phone,
      method: 'mom',
      payoutId: `SKIPPED-${Date.now()}`,
      status: 'skipped',
      requestedBy: input.requestedBy,
      requestedByLabel: input.requestedByLabel,
      balanceBefore,
      error: `Insufficient balance (${balanceBefore} RWF) for ${totalAmount} RWF owed`,
    });
    return {
      ran: false,
      reason: `Insufficient balance (${balanceBefore} RWF) for ${totalAmount} RWF owed`,
      batchId,
      bookingCount: payable.length,
      totalAmount,
      balanceBefore,
    };
  }

  // Write the intent before touching pawaPay. If the process dies between here
  // and the provider call, the row is still there for the reconciler/audit.
  const batchId = uuidv4();
  const record = await PayoutBatch.create({
    batchId,
    totalAmount,
    bookingCount: payable.length,
    bookingIds: objectIds,
    phoneNumber: phone,
    method: 'mom',
    payoutId: `PROCESSING-${Date.now()}`,
    status: 'processing',
    requestedBy: input.requestedBy,
    requestedByLabel: input.requestedByLabel,
    balanceBefore,
  });

  try {
    const { payoutId } = await paymentService.initiateBatchPayout({
      amount: totalAmount,
      currency: 'RWF',
      phoneNumber: phone,
      method: 'mom',
      batchId,
      bookingCount: payable.length,
    });

    await Booking.updateMany(
      { _id: { $in: objectIds } },
      {
        $set: {
          payoutStatus: 'disbursed',
          payoutBatchId: batchId,
          disbursedAt: new Date(),
        },
      }
    );

    const balanceAfter = await paymentService.getWalletBalance('RWA');
    await PayoutBatch.updateOne(
      { _id: record._id },
      { $set: { payoutId, status: 'submitted', balanceAfter: balanceAfter ?? undefined } }
    );

    const measuredFee =
      balanceBefore != null && balanceAfter != null
        ? Math.max(0, balanceBefore - balanceAfter - totalAmount)
        : undefined;

    await AuditLog.create({
      action: 'payout.executed',
      entityType: 'PayoutBatch',
      entityId: record._id,
      actor: input.requestedBy,
      subject: batchId,
      after: {
        totalAmount,
        bookingCount: payable.length,
        phoneNumber: phone,
        providerPayoutId: payoutId,
        balanceBefore,
        balanceAfter,
      },
      ip: input.ip,
      userAgent: input.userAgent,
    });

    console.log(
      `[Payout] Manual payout ${batchId} dispatched by ${input.requestedByLabel || input.requestedBy}: ` +
        `${payable.length} booking(s), ${totalAmount} RWF → ${phone} (payout ${payoutId}).`
    );

    return {
      ran: true,
      batchId,
      payoutId,
      bookingCount: payable.length,
      totalAmount,
      balanceBefore,
      balanceAfter,
      measuredFee,
    };
  } catch (error: any) {
    const message = error.message || String(error);
    await PayoutBatch.updateOne(
      { _id: record._id },
      { $set: { status: 'failed', error: message } }
    );
    await AuditLog.create({
      action: 'payout.failed',
      entityType: 'PayoutBatch',
      entityId: record._id,
      actor: input.requestedBy,
      subject: batchId,
      after: { totalAmount, bookingCount: payable.length, phoneNumber: phone, error: message },
      ip: input.ip,
      userAgent: input.userAgent,
    });
    console.error(`[Payout] Manual payout ${batchId} failed:`, message);

    // Bookings stay pending_disbursement: the money never left.
    return {
      ran: false,
      reason: message,
      batchId,
      bookingCount: payable.length,
      totalAmount,
      balanceBefore,
    };
  }
}

export async function recordFailedPinAttempt(params: {
  actor: mongoose.Types.ObjectId;
  actorLabel?: string;
  bookingCount: number;
  ip?: string;
  userAgent?: string;
}) {
  await AuditLog.create({
    action: 'payout.pin_rejected',
    entityType: 'PayoutBatch',
    actor: params.actor,
    subject: params.actorLabel,
    after: { bookingCount: params.bookingCount },
    ip: params.ip,
    userAgent: params.userAgent,
  });
  console.warn(
    `[Payout] Rejected payout: incorrect PIN from ${params.actorLabel || params.actor} ` +
      `(${params.bookingCount} booking(s), ip ${params.ip || 'unknown'}).`
  );
}

/** Re-check recently submitted payouts and mark COMPLETED ones as completed. */
export async function reconcilePendingBatches() {
  const recent = await PayoutBatch.find({ status: { $in: ['submitted', 'processing'] } })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  for (const batch of recent) {
    // Sandbox/simulated and pre-dispatch ids have nothing to poll.
    if (batch.payoutId.startsWith('SIM-') || batch.payoutId.startsWith('SKIPPED-')) continue;
    if (batch.payoutId.startsWith('PROCESSING-')) {
      // The process died before the provider call returned. The bookings were
      // never marked disbursed, so this is safe to mark failed and retry.
      await PayoutBatch.updateOne(
        { _id: batch._id },
        { $set: { status: 'failed', error: 'Interrupted before pawaPay responded; no funds were sent' } }
      );
      console.warn(`[Payout] Batch ${batch.batchId} was interrupted mid-dispatch and has been released for retry.`);
      continue;
    }
    const { status } = await paymentService.verifyPayout(batch.payoutId);
    if (status === 'COMPLETED') {
      const settledBalance = await paymentService.getWalletBalance('RWA');
      await PayoutBatch.updateOne(
        { _id: batch._id },
        { $set: { status: 'completed', balanceAfter: settledBalance ?? batch.balanceAfter } }
      );
      console.log(`[Payout] Batch ${batch.batchId} verified COMPLETED (${batch.totalAmount} RWF).`);
    } else if (status === 'FAILED' || status === 'CANCELLED' || status === 'REJECTED') {
      await PayoutBatch.updateOne({ _id: batch._id }, { $set: { status: 'failed', error: `pawaPay: ${status}` } });
      console.warn(`[Payout] Batch ${batch.batchId} reported ${status} by pawaPay.`);
    }
  }
}

let reconcileTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Payouts are released manually, but pawaPay settles them asynchronously — so
 * this still has to poll. It only syncs the status of payouts already sent; it
 * never moves money on its own.
 */
export function startPayoutReconciler() {
  if (reconcileTimer) return;
  reconcileTimer = setInterval(async () => {
    try {
      await reconcilePendingBatches();
    } catch (error) {
      console.error('[Payout] Reconcile error:', error);
    }
  }, 60 * 60 * 1000);
  console.log('[Payout] Manual payouts only. Status reconciler running hourly.');
  reconcilePendingBatches().catch((e) => console.error('[Payout] Initial reconcile error:', e));
}

export function stopPayoutReconciler() {
  if (reconcileTimer) {
    clearInterval(reconcileTimer);
    reconcileTimer = null;
  }
}
