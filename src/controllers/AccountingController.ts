import { Response } from 'express';
import Booking from '../models/Booking';
import PayoutBatch from '../models/PayoutBatch';
import SystemSetting from '../models/SystemSetting';
import { AuthRequest } from '../middlewares/auth';
import { sendSuccess, sendError } from '../utils/response';
import { paymentService } from '../services/PaymentService';
import { runDailyPayout } from '../services/PayoutService';
import { PAYOUT_FEE, DEPOSIT_FEE_RATE } from '../controllers/BookingController';

async function getPayoutConfig() {
  const phoneSetting = await SystemSetting.findOne({ key: 'system_payout_phone' });
  return {
    phone: ((phoneSetting?.value as string) || '').trim(),
    method: 'mom' as const,
  };
}

export async function getPayoutSummary(req: AuthRequest, res: Response) {
  try {
    const config = await getPayoutConfig();
    const balance = await paymentService.getWalletBalance('RWA');

    const [pendingAgg, recentBatches] = await Promise.all([
      Booking.aggregate([
        { $match: { payoutStatus: 'pending_disbursement', paymentStatus: 'paid' } },
        {
          $group: {
            _id: null,
            total: { $sum: '$payoutAmount' },
            count: { $sum: 1 },
            systemFees: { $sum: '$systemFee' },
            depositFees: { $sum: '$depositFee' },
            payoutFees: { $sum: '$payoutFee' },
          },
        },
      ]),
      PayoutBatch.find().sort({ createdAt: -1 }).limit(30).lean(),
    ]);

    const pending = pendingAgg[0] || { total: 0, count: 0, systemFees: 0, depositFees: 0, payoutFees: 0 };

    const feeEconomics = await Booking.aggregate([
      { $match: { paymentStatus: 'paid' } },
      {
        $group: {
          _id: null,
          systemFees: { $sum: '$systemFee' },
          depositFees: { $sum: '$depositFee' },
          netSystemFees: { $sum: '$netSystemFee' },
        },
      },
    ]);

    const completedBatches = await PayoutBatch.find({
      status: 'completed',
      balanceBefore: { $exists: true, $ne: null },
      balanceAfter: { $exists: true, $ne: null },
    })
      .select('totalAmount balanceBefore balanceAfter')
      .lean();

    const batchFeesPaid = completedBatches.reduce((sum, b: any) => {
      const measured = (b.balanceBefore ?? 0) - (b.balanceAfter ?? 0) - b.totalAmount;
      return sum + Math.max(0, measured);
    }, 0);

    return sendSuccess(res, {
      config: { phone: config.phone, method: config.method },
      walletBalance: balance,
      pending,
      payoutFeePerPayout: PAYOUT_FEE,
      depositFeeRate: DEPOSIT_FEE_RATE,
      feeEconomics: feeEconomics[0] || {
        systemFees: 0,
        depositFees: 0,
        netSystemFees: 0,
      },
      batchFeesPaid,
      recentBatches: recentBatches.map((b) => ({
        _id: b._id,
        batchId: b.batchId,
        totalAmount: b.totalAmount,
        bookingCount: b.bookingCount,
        phoneNumber: b.phoneNumber,
        method: b.method,
        payoutId: b.payoutId,
        status: b.status,
        balanceBefore: b.balanceBefore,
        balanceAfter: b.balanceAfter,
        measuredFee:
          b.status === 'completed' && b.balanceBefore != null && b.balanceAfter != null
            ? Math.max(0, b.balanceBefore - b.balanceAfter - b.totalAmount)
            : undefined,
        error: b.error,
        createdAt: b.createdAt,
      })),
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function updatePayoutPhone(req: AuthRequest, res: Response) {
  try {
    const { phone } = req.body;
    if (!phone || typeof phone !== 'string' || !phone.trim()) {
      return sendError(res, 'Phone number is required');
    }
    const clean = phone.trim().replace(/\s+/g, '');
    if (!/^\+?[0-9]{9,15}$/.test(clean)) {
      return sendError(res, 'Invalid phone number');
    }

    await SystemSetting.findOneAndUpdate(
      { key: 'system_payout_phone' },
      { value: clean, description: 'Phone number that receives nightly bulk payouts' },
      { upsert: true, new: true }
    );
    await SystemSetting.findOneAndUpdate(
      { key: 'system_payout_method' },
      { value: 'mom', description: 'Payouts always use MTN MoMo (both MTN & Airtel share the same provider)' },
      { upsert: true, new: true }
    );

    return sendSuccess(res, { phone: clean, method: 'mom' }, 'Payout phone updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function runPayoutNow(req: AuthRequest, res: Response) {
  try {
    const result = await runDailyPayout();
    if (!result.ran) {
      return sendSuccess(res, result, result.reason || 'Nothing to pay out');
    }
    return sendSuccess(res, result, 'Payout batch dispatched');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
