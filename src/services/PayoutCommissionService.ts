import { Types } from 'mongoose';
import PromoterPayout, { IPromoterPayout } from '../models/PromoterPayout';
import PromoterCommission from '../models/PromoterCommission';
import User from '../models/User';
import AuditLog from '../models/AuditLog';
import Notification from '../models/Notification';
import { paymentService } from './PaymentService';
import {
  PROMOTER_SETTINGS,
  PROMOTER_MIN_PAYOUT_FLOOR,
  getSetting,
} from './SystemSettingService';
import { captureCommission } from './CommissionService';

export interface PayoutRunResult {
  ran: boolean;
  reason?: string;
  processed: number;
  paid: number;
  failed: number;
  totalAmount: number;
}

/**
 * Rejections that will never succeed on a retry. Anything in this list gives
 * the money straight back to the promoter's available balance; everything else
 * is treated as transient and left pending for the next sweep.
 *
 * Auth failures matter here: a wrong pawaPay token fails identically every
 * time, so treating it as transient would strand the whole balance in `pending`
 * with no way out.
 */
const FINAL_FAILURE_CODES = [
  'INSUFFICIENT_FUNDS',
  'INVALID_ACCOUNT',
  'ACCOUNT_CLOSED',
  // pawaPay reports a bad/placeholder token as `AUTHENTICATION_ERROR`
  // (confirmed against the live sandbox), not `UNAUTHORIZED`.
  'AUTHENTICATION_ERROR',
  'AUTHORIZATION_ERROR',
  'UNAUTHORIZED',
  'UNAUTHENTICATED',
  'INVALID_TOKEN',
  'INVALID_API_KEY',
  'FORBIDDEN',
];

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
  // Any balance above zero is paid out in full — there is no accumulation
  // threshold. The check only guards against a zero/negative ledger producing
  // a payout instruction.
  if (!(amount > 0)) return null;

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
 * Run payouts for every promoter holding a balance.
 *
 * There is no minimum: any promoter with an available balance above zero is
 * paid. Safe to call on a schedule or straight after a commission is credited —
 * in-flight payouts are skipped.
 */
export async function runPromoterPayouts(): Promise<PayoutRunResult> {
  const result: PayoutRunResult = {
    ran: true,
    processed: 0,
    paid: 0,
    failed: 0,
    totalAmount: 0,
  };

  const enabled = await getSetting<boolean>(PROMOTER_SETTINGS.PAYOUT_ENABLED, true);
  if (enabled !== true) {
    return { ...result, ran: false, reason: 'promoter_payouts_disabled' };
  }

  // Aggregate first so we only touch promoters who can actually be paid.
  const balances = await PromoterCommission.aggregate([
    { $match: { status: 'earned' } },
    { $group: { _id: '$promoter', total: { $sum: '$amount' } } },
    { $match: { total: { $gte: PROMOTER_MIN_PAYOUT_FLOOR } } },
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

/**
 * Safety-net cadence. The primary trigger is `settlePromoterNow`, called the
 * moment a commission is credited, so payouts normally land within seconds of a
 * booking payment verifying. This sweep only catches commissions credited while
 * the trigger failed or the process restarted mid-run.
 */
const RUN_INTERVAL_MS = 5 * 60 * 1000;
let payoutTimer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** Run one sweep, refusing to overlap with an in-flight run. */
async function runOnce(): Promise<PayoutRunResult | null> {
  if (running) return null;
  running = true;
  try {
    return await runPromoterPayouts();
  } catch (err: any) {
    console.error('[PromoterPayouts] run failed:', err?.message || err);
    return null;
  } finally {
    running = false;
  }
}

/**
 * Pay out a single promoter's balance immediately, in the background.
 *
 * Fire-and-forget: a payout failure must never fail the booking payment that
 * triggered it. Runs asynchronously so the customer's payment response is not
 * held up by the mobile-money provider round trip.
 */
export function settlePromoterNow(promoterId: Types.ObjectId | string): void {
  const id = Types.ObjectId.isValid(promoterId)
    ? new Types.ObjectId(String(promoterId))
    : null;
  if (!id) return;

  // Defer so the caller (a payment webhook or verify sweep) returns first.
  setImmediate(() => {
    void (async () => {
      try {
        const payout = await queuePayout({ promoterId: id, source: 'commission_captured' });
        if (!payout) return;
        const outcome = await processPayout(payout._id);
        console.log(
          `[PromoterPayouts] immediate ${payout.reference} amount=${payout.amount} status=${outcome.status}`
        );
      } catch (err: any) {
        console.error('[PromoterPayouts] immediate payout failed:', err?.message || err);
      }
    })();
  });
}

/**
 * Credit the referring promoter for a verified payment and, if that produced
 * withdrawable money, settle it straight away.
 *
 * This is the entry point every payment-verification path uses, so the payout
 * runs seconds after the customer's payment clears rather than waiting for the
 * sweeper. The payout itself is fire-and-forget: it can never turn a paid
 * booking into an error.
 */
export async function captureCommissionAndSettle(params: {
  bookingId: Types.ObjectId | string;
  actorId?: Types.ObjectId | string;
  source?: string;
}): Promise<{ captured: boolean; reason?: string; payoutTriggered: boolean }> {
  const result = await captureCommission(params);
  const promoterId = result.commission?.promoter;
  // Only a freshly earned commission makes money withdrawable; a no-op call
  // (already captured, not paid, no promoter) must not trigger a payout.
  const payoutTriggered = Boolean(result.created && promoterId);
  if (payoutTriggered) settlePromoterNow(promoterId);
  return { captured: Boolean(result.created), reason: result.reason, payoutTriggered };
}

/** Start the promoter payout sweeper (idempotent). */
export function startPromoterPayoutScheduler() {
  if (payoutTimer) return;
  console.log(
    `[PromoterPayouts] Automatic payouts armed. Immediate on commission capture + sweep every ${RUN_INTERVAL_MS / 60000} min.`
  );
  payoutTimer = setInterval(() => {
    void runOnce().then((r) => {
      if (r && r.processed > 0) {
        console.log(
          `[PromoterPayouts] processed=${r.processed} paid=${r.paid} failed=${r.failed} amount=${r.totalAmount}`
        );
      }
    });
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
