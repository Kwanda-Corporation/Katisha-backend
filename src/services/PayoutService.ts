import { v4 as uuidv4 } from 'uuid';
import Booking from '../models/Booking';
import PayoutBatch from '../models/PayoutBatch';
import SystemSetting from '../models/SystemSetting';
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
}

async function getPayoutConfig(): Promise<{ phone: string; method: 'mom' }> {
  const phoneSetting = await SystemSetting.findOne({ key: 'system_payout_phone' });
  return {
    phone: ((phoneSetting?.value as string) || '').trim(),
    method: 'mom',
  };
}

/**
 * Nightly aggregation step (00:00 CAT):
 *  1. Gather every paid booking still marked `pending_disbursement`.
 *  2. Sum the agency money owed (agencyAmount — the service fee is NOT included).
 *  3. Check the pawaPay wallet balance first.
 *  4. Dispatch ONE single payout to the admin-configured phone number.
 *  5. Mark all processed bookings `disbursed`.
 *  6. Record the batch + balance before/after for accounting.
 */
export async function runDailyPayout(): Promise<PayoutRunResult> {
  try {
    const config = await getPayoutConfig();
    if (!config.phone) {
      return { ran: false, reason: 'No payout phone configured (system_payout_phone)' };
    }

    const pending = await Booking.find({
      payoutStatus: 'pending_disbursement',
      paymentStatus: 'paid',
      status: { $in: ['confirmed', 'issued'] },
    })
      .select('_id payoutAmount agencyAmount referenceCode')
      .lean();

    if (!pending.length) {
      return { ran: false, reason: 'No pending disbursements' };
    }

    const totalAmount = Math.round(
      pending.reduce((sum, b) => sum + (Number(b.payoutAmount) || 0), 0)
    );
    if (totalAmount <= 0) {
      return { ran: false, reason: 'Pending bookings have zero payout amount' };
    }

    const balanceBefore = await paymentService.getWalletBalance('RWA');
    if (balanceBefore !== null && balanceBefore < totalAmount) {
      await PayoutBatch.create({
        batchId: uuidv4(),
        totalAmount,
        bookingCount: pending.length,
        bookingIds: pending.map((b) => b._id),
        phoneNumber: config.phone,
        method: config.method,
        payoutId: `SKIPPED-${Date.now()}`,
        status: 'skipped',
        balanceBefore,
        error: `Insufficient balance (${balanceBefore} RWF) for ${totalAmount} RWF owed`,
      });
      return {
        ran: false,
        reason: `Insufficient balance (${balanceBefore} RWF) for ${totalAmount} RWF owed`,
        bookingCount: pending.length,
        totalAmount,
        balanceBefore,
      };
    }

    const batchId = uuidv4();
    try {
      const { payoutId } = await paymentService.initiateBatchPayout({
        amount: totalAmount,
        currency: 'RWF',
        phoneNumber: config.phone,
        method: config.method,
        batchId,
        bookingCount: pending.length,
      });

      const bookingIds = pending.map((b) => b._id);
      await Booking.updateMany(
        { _id: { $in: bookingIds } },
        {
          $set: {
            payoutStatus: 'disbursed',
            payoutBatchId: batchId,
            disbursedAt: new Date(),
          },
        }
      );

      const balanceAfter = await paymentService.getWalletBalance('RWA');
      const measuredFee =
        balanceBefore != null && balanceAfter != null
          ? Math.max(0, balanceBefore - balanceAfter - totalAmount)
          : undefined;

      await PayoutBatch.create({
        batchId,
        totalAmount,
        bookingCount: pending.length,
        bookingIds,
        phoneNumber: config.phone,
        method: config.method,
        payoutId,
        status: 'submitted',
        balanceBefore,
        balanceAfter,
      });

      console.log(
        `[Payout] Batch ${batchId} dispatched: ${pending.length} booking(s), ` +
          `${totalAmount} RWF → ${config.phone} (payout ${payoutId}). ` +
          `Balance ${balanceBefore ?? '?'} → ${balanceAfter ?? '?'} RWF. ` +
          `Single batch payout — one pawaPay fee instead of ${pending.length} separate ones.`
      );

      return {
        ran: true,
        batchId,
        payoutId,
        bookingCount: pending.length,
        totalAmount,
        balanceBefore,
        balanceAfter,
        measuredFee,
      };
    } catch (error: any) {
      await PayoutBatch.create({
        batchId,
        totalAmount,
        bookingCount: pending.length,
        bookingIds: pending.map((b) => b._id),
        phoneNumber: config.phone,
        method: config.method,
        payoutId: `FAILED-${Date.now()}`,
        status: 'failed',
        balanceBefore,
        error: error.message || String(error),
      });
      console.error(`[Payout] Batch ${batchId} failed:`, error.message || error);
      return {
        ran: false,
        reason: error.message || 'Payout failed',
        batchId,
        bookingCount: pending.length,
        totalAmount,
        balanceBefore,
      };
    }
  } catch (error: any) {
    console.error('[Payout] Unexpected error during daily payout:', error);
    return { ran: false, reason: error.message || 'Unexpected error' };
  }
}

/** Re-check recently submitted batches and mark COMPLETED ones as completed. */
export async function reconcilePendingBatches() {
  const recent = await PayoutBatch.find({ status: 'submitted' })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  for (const batch of recent) {
    if (batch.payoutId.startsWith('SIM-') || batch.payoutId.startsWith('SKIPPED-')) continue;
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

/** Milliseconds until the next 00:00 CAT (Rwanda Time = UTC+2, no DST → 22:00 UTC). */
function msUntilNextMidnightCAT(): number {
  const now = new Date();
  const next = new Date(now);
  next.setUTCHours(22, 0, 0, 0);
  next.setUTCMinutes(0, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }
  return next.getTime() - now.getTime();
}

let payoutTimer: ReturnType<typeof setTimeout> | null = null;
let reconcileTimer: ReturnType<typeof setInterval> | null = null;
let payoutRunning = false;

async function runScheduled() {
  if (payoutRunning) return;
  payoutRunning = true;
  try {
    await runDailyPayout();
  } catch (error) {
    console.error('[Payout] Scheduled run error:', error);
  } finally {
    payoutRunning = false;
  }
}

function scheduleNext() {
  const delay = msUntilNextMidnightCAT();
  payoutTimer = setTimeout(async () => {
    await runScheduled();
    scheduleNext();
  }, delay);
}

export function startPayoutScheduler() {
  if (payoutTimer) return;
  console.log('[Payout] Daily batch payout scheduled for 00:00 CAT (22:00 UTC) every day.');
  scheduleNext();

  // Payouts settle asynchronously with pawaPay — poll hourly so batches get
  // marked completed and balanceAfter (used for cost reporting) is refreshed.
  if (!reconcileTimer) {
    reconcileTimer = setInterval(async () => {
      try {
        await reconcilePendingBatches();
      } catch (error) {
        console.error('[Payout] Reconcile error:', error);
      }
    }, 60 * 60 * 1000);
    reconcilePendingBatches().catch((e) => console.error('[Payout] Initial reconcile error:', e));
  }
}

export function stopPayoutScheduler() {
  if (payoutTimer) {
    clearTimeout(payoutTimer);
    payoutTimer = null;
  }
  if (reconcileTimer) {
    clearInterval(reconcileTimer);
    reconcileTimer = null;
  }
}
