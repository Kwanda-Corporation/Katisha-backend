import { Types } from 'mongoose';
import PromoterPayout, { IPromoterPayout } from '../models/PromoterPayout';
import PromoterCommission from '../models/PromoterCommission';
import User from '../models/User';
import AuditLog from '../models/AuditLog';
import Notification from '../models/Notification';
import { paymentService } from './PaymentService';
import {
  PROMOTER_SETTINGS,
  PROMOTER_DEFAULT_MIN_PAYOUT,
  getSetting,
} from './SystemSettingService';

export interface PayoutRunResult {
  ran: boolean;
  reason?: string;
  processed: number;
  paid: number;
  failed: number;
  totalAmount: number;
}

const FINAL_FAILURE_CODES = ['INSUFFICIENT_FUNDS', 'INVALID_ACCOUNT', 'ACCOUNT_CLOSED'];

function newReference(): string {
  return `PP-${Date.now().toString(36).toUpperCase()}-${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()}`;
}

/**
 * Claim a promoter's eligible commissions into a pending payout.
 *
 * The conditional `updateMany` on `status: 'earned'` is the concurrency guard:
 * a second caller cannot claim rows another run already flipped to `pending`.
 */
export async function queuePayout(params: {
  promoterId: Types.ObjectId;
  actorId?: Types.ObjectId;
  source?: string;
}): Promise<IPromoterPayout | null> {
  const { promoterId, source = 'manual' } = params;

  const inFlight = await PromoterPayout.findOne({
    promoter: promoterId,
    status: { $in: ['pending', 'processing'] },
  });
  if (inFlight) return null;

  const eligible = await PromoterCommission.find({
    promoter: promoterId,
    status: 'earned',
  }).select('_id amount earnedAt');

  if (eligible.length === 0) return null;

  const amount = eligible.reduce((sum, c) => sum + Number(c.amount), 0);
  const minPayout = Number(
    await getSetting<number>(PROMOTER_SETTINGS.MIN_PAYOUT, PROMOTER_DEFAULT_MIN_PAYOUT)
  );
  if (amount < minPayout) return null;

  const user = await User.findById(promoterId).select(
    'promoterStatus promoterPayoutPhone phone'
  );
  if (!user || user.promoterStatus !== 'active') return null;

  const phone = user.promoterPayoutPhone || user.phone;
  if (!phone) return null;

  const payout = await PromoterPayout.create({
    promoter: promoterId,
    reference: newReference(),
    amount,
    currency: 'RWF',
    method: 'mom',
    phone,
    status: 'pending',
    commissions: eligible.map((c) => c._id),
    commissionCount: eligible.length,
    breakdown: { gross: amount, reversed: 0, net: amount },
  });

  const claimed = await PromoterCommission.updateMany(
    { _id: { $in: eligible.map((c) => c._id) }, status: 'earned' },
    { $set: { status: 'pending', payout: payout._id } }
  );

  if (claimed.modifiedCount !== eligible.length) {
    // Lost the race; discard the orphan payout row.
    await PromoterPayout.deleteOne({ _id: payout._id }).catch(() => {});
    return null;
  }

  await AuditLog.create({
    action: 'promoter.payout_queued',
    entityType: 'PromoterPayout',
    entityId: payout._id,
    actor: params.actorId,
    subject: promoterId.toString(),
    after: { amount, reference: payout.reference, source, commissionCount: eligible.length },
  }).catch(() => {});

  return payout;
}

/** Send a queued payout through pawaPay and settle the commission rows. */
export async function processPayout(payoutId: Types.ObjectId | string) {
  const payout = await PromoterPayout.findById(payoutId);
  if (!payout) return { status: 'missing' as const };
  if (payout.status !== 'pending') return { status: payout.status };

  payout.status = 'processing';
  payout.attempts += 1;
  payout.lastAttemptAt = new Date();
  await payout.save();

  try {
    const { payoutId: providerPayoutId } = await paymentService.initiateBatchPayout({
      amount: payout.amount,
      currency: payout.currency,
      phoneNumber: payout.phone,
      method: payout.method,
      batchId: payout.reference,
      bookingCount: payout.commissionCount,
    });

    payout.provider = 'pawapay';
    payout.providerReference = providerPayoutId;
    // pawaPay accepted the instruction; the money settles asynchronously.
    payout.status = 'paid';
    payout.processedAt = new Date();
    await payout.save();

    await PromoterCommission.updateMany(
      { payout: payout._id, status: 'pending' },
      { $set: { status: 'paid', paidAt: new Date() } }
    );

    await AuditLog.create({
      action: 'promoter.payout_paid',
      entityType: 'PromoterPayout',
      entityId: payout._id,
      subject: payout.promoter?.toString(),
      after: { amount: payout.amount, providerReference: providerPayoutId },
    }).catch(() => {});

    await Notification.create({
      user: payout.promoter,
      type: 'payment_received',
      title: 'Promoter payout sent',
      message: `RWF ${payout.amount.toLocaleString()} has been sent to your mobile money account.`,
      metadata: { reference: payout.reference, amount: payout.amount },
    }).catch(() => {});

    return { status: 'paid' as const };
  } catch (err: any) {
    const message = err?.message || 'Payout failed';

    // A permanent rejection gives the money straight back to the promoter.
    const permanent = FINAL_FAILURE_CODES.some((code) =>
      message.toUpperCase().includes(code)
    );
    if (permanent) {
      payout.status = 'failed';
    } else {
      // Transient: leave it pending so the next run retries.
      payout.status = 'pending';
    }
    payout.failureReason = message;
    await payout.save();

    if (permanent) {
      await PromoterCommission.updateMany(
        { payout: payout._id, status: 'pending' },
        { $set: { status: 'earned', payout: null } }
      );
    }

    await AuditLog.create({
      action: permanent ? 'promoter.payout_failed' : 'promoter.payout_retry',
      entityType: 'PromoterPayout',
      entityId: payout._id,
      subject: payout.promoter?.toString(),
      after: { reason: message, attempts: payout.attempts },
    }).catch(() => {});

    return { status: payout.status, error: message };
  }
}

/**
 * Run payouts for every promoter holding a balance above the minimum.
 * Safe to call on a schedule: in-flight payouts are skipped.
 */
export async function runPromoterPayouts(): Promise<PayoutRunResult> {
  const result: PayoutRunResult = {
    ran: true,
    processed: 0,
    paid: 0,
    failed: 0,
    totalAmount: 0,
  };

  const enabled = await getSetting<boolean>(PROMOTER_SETTINGS.PAYOUT_ENABLED, false);
  if (enabled !== true) {
    return { ...result, ran: false, reason: 'promoter_payouts_disabled' };
  }

  const minPayout = Number(
    await getSetting<number>(PROMOTER_SETTINGS.MIN_PAYOUT, PROMOTER_DEFAULT_MIN_PAYOUT)
  );

  // Aggregate first so we only touch promoters who can actually be paid.
  const balances = await PromoterCommission.aggregate([
    { $match: { status: 'earned' } },
    { $group: { _id: '$promoter', total: { $sum: '$amount' } } },
    { $match: { total: { $gte: minPayout } } },
  ]);

  for (const row of balances) {
    const payout = await queuePayout({ promoterId: row._id, source: 'scheduler' });
    if (!payout) continue;

    result.processed += 1;
    result.totalAmount += payout.amount;

    const outcome = await processPayout(payout._id);
    if (outcome.status === 'paid') result.paid += 1;
    else result.failed += 1;
  }

  return result;
}

const RUN_INTERVAL_MS = 6 * 60 * 60 * 1000;
let payoutTimer: ReturnType<typeof setInterval> | null = null;

/** Start the promoter payout sweeper (idempotent). */
export function startPromoterPayoutScheduler() {
  if (payoutTimer) return;
  payoutTimer = setInterval(() => {
    runPromoterPayouts()
      .then((r) => {
        if (r.processed > 0) {
          console.log(
            `[PromoterPayouts] processed=${r.processed} paid=${r.paid} failed=${r.failed} amount=${r.totalAmount}`
          );
        }
      })
      .catch((err) =>
        console.error('[PromoterPayouts] run failed:', err?.message || err)
      );
  }, RUN_INTERVAL_MS);
  // Don't hold the event loop open on its own.
  payoutTimer.unref?.();
}

export function stopPromoterPayoutScheduler() {
  if (payoutTimer) {
    clearInterval(payoutTimer);
    payoutTimer = null;
  }
}
