import { Response } from 'express';
import mongoose from 'mongoose';
import Booking from '../models/Booking';
import PayoutBatch from '../models/PayoutBatch';
import AuditLog from '../models/AuditLog';
import SystemSetting from '../models/SystemSetting';
import { AuthRequest } from '../middlewares/auth';
import { sendSuccess, sendError } from '../utils/response';
import { paymentService } from '../services/PaymentService';
import {
  createManualPayout,
  isPayoutConfigured,
  listPayableBookings,
  recordFailedPinAttempt,
  savePayoutPin,
  verifyPayoutPin,
} from '../services/PayoutService';
import { TICKET_PRICING } from '../utils/serviceFee';

/** The payout PIN is exactly this many digits; the UI collects the same. */
const PAYOUT_PIN_LENGTH = 8;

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
      payoutMode: 'manual',
      pinConfigured: isPayoutConfigured(),
      walletBalance: balance,
      pending,
      payoutFeePerPayout: TICKET_PRICING.payoutFixed.MTN,
      depositFeeRate: TICKET_PRICING.depositRate.MTN,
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
        requestedByLabel: b.requestedByLabel,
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

/** Paginated payout history for the accounting table (summary stays at 30 rows). */
export async function getPayoutHistory(req: AuthRequest, res: Response) {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 10));
    const skip = (page - 1) * limit;

    const filter: any = {};
    if (typeof req.query.status === 'string' && req.query.status) {
      filter.status = req.query.status;
    }

    const [batches, total] = await Promise.all([
      PayoutBatch.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      PayoutBatch.countDocuments(filter),
    ]);

    return sendSuccess(res, {
      batches: batches.map((b) => ({
        id: String(b._id),
        batchId: b.batchId,
        totalAmount: b.totalAmount,
        bookingCount: b.bookingCount,
        phoneNumber: b.phoneNumber,
        method: b.method,
        payoutId: b.payoutId,
        status: b.status,
        requestedByLabel: b.requestedByLabel,
        balanceBefore: b.balanceBefore,
        balanceAfter: b.balanceAfter,
        measuredFee:
          b.status === 'completed' && b.balanceBefore != null && b.balanceAfter != null
            ? Math.max(0, b.balanceBefore - b.balanceAfter - b.totalAmount)
            : undefined,
        error: b.error,
        createdAt: b.createdAt,
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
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
      { value: clean, description: 'Default phone number prefilled for manual payouts' },
      { upsert: true, new: true }
    );
    await SystemSetting.findOneAndUpdate(
      { key: 'system_payout_method' },
      { value: 'mom', description: 'Payouts always use MTN MoMo (both MTN & Airtel share the same provider)' },
      { upsert: true, new: true }
    );

    return sendSuccess(res, { phone: clean, method: 'mom' }, 'Default payout phone updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Set (or replace) the payout PIN. The value is encrypted before it ever
 * touches the database and never echoed back in the response.
 */
export async function setPayoutPin(req: AuthRequest, res: Response) {
  try {
    if (!req.user) {
      return sendError(res, 'Authentication required', 401);
    }

    const { pin } = req.body || {};
    if (typeof pin !== 'string' || !new RegExp(`^\\d{${PAYOUT_PIN_LENGTH}}$`).test(pin)) {
      return sendError(res, `PIN must be exactly ${PAYOUT_PIN_LENGTH} digits`);
    }

    const actor = new mongoose.Types.ObjectId(req.user.userId);
    await savePayoutPin({
      pin,
      setBy: actor,
      setByLabel: req.user.email || req.user.phone,
    });

    await AuditLog.create({
      action: 'payout.pin_set',
      entityType: 'PayoutPin',
      actor,
      subject: req.user.email || req.user.phone,
      ip: req.ip,
      userAgent: req.get('user-agent') || undefined,
    });

    return sendSuccess(res, { pinConfigured: true }, 'Payout PIN set successfully', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** The pending-disbursement bookings an admin can select for a payout. */
export async function getPayableBookings(req: AuthRequest, res: Response) {
  try {
    const bookings = await listPayableBookings();
    return sendSuccess(res, {
      bookings: bookings.map((b: any) => ({
        id: String(b._id),
        referenceCode: b.referenceCode,
        travelDate: b.travelDate,
        seats: b.seats,
        amount: b.payoutAmount,
        agency: b.agency?.name || null,
        createdAt: b.createdAt,
      })),
      total: Math.round(bookings.reduce((sum: number, b: any) => sum + (Number(b.payoutAmount) || 0), 0)),
      count: bookings.length,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Release money for a hand-picked set of bookings to a hand-typed phone number.
 * Requires the payout PIN; without a correct PIN nothing is dispatched.
 */
export async function executeManualPayout(req: AuthRequest, res: Response) {
  try {
    if (!req.user) {
      return sendError(res, 'Authentication required', 401);
    }
    if (!isPayoutConfigured()) {
      return sendError(res, 'Payouts are disabled: PAYOUT_PIN is not configured on the server', 503);
    }

    const actor = new mongoose.Types.ObjectId(req.user.userId);
    const actorLabel = req.user.email || req.user.phone;
    const { bookingIds, phoneNumber, pin } = req.body || {};

    if (!Array.isArray(bookingIds)) {
      return sendError(res, 'bookingIds must be an array of booking ids');
    }

    if (!verifyPayoutPin(pin)) {
      await recordFailedPinAttempt({
        actor,
        actorLabel,
        bookingCount: bookingIds.length,
        ip: req.ip,
        userAgent: req.get('user-agent') || undefined,
      });
      return sendError(res, 'Incorrect payout PIN. No money was sent.', 403);
    }

    const result = await createManualPayout({
      bookingIds,
      phoneNumber,
      requestedBy: actor,
      requestedByLabel: actorLabel,
      ip: req.ip,
      userAgent: req.get('user-agent') || undefined,
    });

    if (!result.ran) {
      return sendError(res, result.reason || 'Payout could not be completed', 400, {
        rejectedBookingIds: result.rejectedBookingIds,
      });
    }

    return sendSuccess(
      res,
      result,
      `Paid out ${result.totalAmount} RWF for ${result.bookingCount} booking(s) to ${phoneNumber}`,
      201,
    );
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
