import { Request, Response } from 'express';
import Booking from '../models/Booking';
import PayoutBatch from '../models/PayoutBatch';
import { paymentService } from '../services/PaymentService';
import { applyCallbackStatus } from '../services/DepositVerifyService';

/**
 * pawaPay deposit callback — configured in the PawaPay Dashboard under
 * System Configuration → Callback URLs → Deposit status.
 *
 * pawaPay POSTs to this URL the moment a deposit reaches a FINAL status
 * (COMPLETED or FAILED). Payload: { depositId, status, ... }.
 *
 * Requirements from pawaPay: idempotent, unauthenticated, public HTTPS with a
 * trusted CA cert, and return HTTP 200 to mark the callback delivered (they
 * retry for 15 minutes otherwise). The endpoint is mounted BEFORE the rate
 * limiter so it is never throttled.
 */
export async function pawaPayCallback(req: Request, res: Response) {
  try {
    const { depositId, status } = req.body || {};

    if (!depositId) {
      return res.status(200).json({ ok: true });
    }

    const result = await applyCallbackStatus(String(depositId), String(status || '').toUpperCase());
    console.log(`[pawaPay] Callback for deposit ${depositId} → ${status} (${result ?? 'no-op'})`);
    return res.status(200).json({ ok: true, result });
  } catch (error: any) {
    console.error('[pawaPay] Callback handler error:', error?.message || error);
    // Always 200: the sweeper + frontend polling are the safety net if a
    // callback ever hits a transient handler bug.
    return res.status(200).json({ ok: true });
  }
}

/**
 * pawaPay payout callback — configured in the PawaPay Dashboard under
 * System Configuration → Callback URLs → Payout status.
 *
 * Payload: { payoutId, status, ... } where status is the FINAL payout state
 * (COMPLETED or FAILED). Same webhook rules as the deposit callback: public,
 * idempotent, return HTTP 200.
 */
export async function pawaPayoutCallback(req: Request, res: Response) {
  try {
    const { payoutId, status } = req.body || {};
    if (!payoutId) {
      return res.status(200).json({ ok: true });
    }

    const batch = await PayoutBatch.findOne({ payoutId: String(payoutId) });
    if (!batch) {
      console.log(`[pawaPay] Payout callback for unknown payout ${payoutId} (${status})`);
      return res.status(200).json({ ok: true });
    }

    const st = String(status || '').toUpperCase();
    if (st === 'COMPLETED') {
      let settledBalance;
      try {
        settledBalance = await paymentService.getWalletBalance('RWA');
      } catch {
        settledBalance = batch.balanceAfter;
      }
      await PayoutBatch.updateOne(
        { _id: batch._id },
        { $set: { status: 'completed', balanceAfter: settledBalance ?? batch.balanceAfter } }
      );
      console.log(`[pawaPay] Payout callback: batch ${batch.batchId} COMPLETED (${batch.totalAmount} RWF).`);
    } else if (['FAILED', 'CANCELLED', 'REJECTED'].includes(st)) {
      // The money was never delivered — release the bookings so the next
      // nightly batch retries the payout instead of leaving them "disbursed".
      await Booking.updateMany(
        { _id: { $in: batch.bookingIds } },
        { $set: { payoutStatus: 'pending_disbursement', payoutBatchId: null, disbursedAt: null } }
      );
      await PayoutBatch.updateOne(
        { _id: batch._id },
        { $set: { status: 'failed', error: `pawaPay: ${st}` } }
      );
      console.warn(`[pawaPay] Payout callback: batch ${batch.batchId} ${st} — ${batch.bookingCount} booking(s) requeued.`);
    }
    // else: ACCEPTED/SUBMITTED/PROCESSING — still in flight; nothing to do.

    return res.status(200).json({ ok: true });
  } catch (error: any) {
    console.error('[pawaPay] Payout callback handler error:', error?.message || error);
    // Always 200: reconcilePendingBatches is the safety net.
    return res.status(200).json({ ok: true });
  }
}
