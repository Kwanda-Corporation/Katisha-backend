import { Types } from 'mongoose';
import User from '../models/User';
import Booking from '../models/Booking';
import Referral from '../models/Referral';
import PromoterCommission from '../models/PromoterCommission';
import AuditLog from '../models/AuditLog';
import {
  PROMOTER_SETTINGS,
  PROMOTER_DEFAULT_COMMISSION_RATE,
  getSetting,
  isPromoterProgramEnabled,
} from './SystemSettingService';

const RWF = 'RWF';
const DUPLICATE_KEY = 11000;

export interface AttributionResult {
  promoter?: Types.ObjectId;
  referral?: Types.ObjectId;
  code?: string;
  /** Why the submitted code was not used, for audit + customer feedback. */
  rejectedReason?:
    | 'promoter_program_disabled'
    | 'malformed_code'
    | 'unknown_code'
    | 'promoter_inactive'
    | 'self_referral'
    | 'already_referred';
}

/**
 * Normalize a user-typed code to the canonical stored form.
 *
 * Codes are stored uppercase with their display hyphen (`KT-A1B2C3`). Customers
 * routinely retype them without the hyphen or in lowercase, so separators are
 * removed for matching only — never from the value we store.
 */
function normalizeCode(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Re-render a separator-free code into the canonical hyphenated form. */
function toCanonicalCode(code: string): string | undefined {
  const match = /^KT([A-Z0-9]{6,})$/.exec(code);
  return match ? `KT-${match[1]}` : undefined;
}

/**
 * Look up a promoter by code, tolerating `KT A1B2C3` / `kta1b2c3` / `KT-A1B2C3`.
 */
export async function findPromoterByCode(code: string) {
  const canonical = toCanonicalCode(code);
  if (canonical) {
    const exact = await User.findOne({ promoterCode: canonical }).select(
      '_id roles promoterStatus role'
    );
    if (exact) return exact;
  }
  // Fall back to a case-insensitive scan of the stored (hyphenated) values.
  return User.findOne({
    promoterCode: new RegExp(`^${code.split('').map(escapeRe).join('[\\s-]*?')}$`, 'i'),
  }).select('_id roles promoterStatus role');
}

/**
 * Resolve whatever the customer typed into a promoter document. Codes are shown
 * with their hyphen (`KT-A1B2C3`) but retyped without it, so an exact match on
 * the raw string is not enough — every caller must go through here.
 */
export function resolvePromoterByCode(raw: unknown) {
  const code = normalizeCode(raw);
  if (!code) return Promise.resolve(null);
  return findPromoterByCode(code);
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `KT-` + 6 base32 chars, avoiding visually ambiguous characters. */
function generatePromoterCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `KT-${out}`;
}

export async function generateUniquePromoterCode(times = 6): Promise<string> {
  for (let i = 0; i < times; i++) {
    const code = generatePromoterCode();
    const exists = await User.exists({ promoterCode: code });
    if (!exists) return code;
  }
  // Fall back to a timestamp-suffixed code rather than looping forever.
  return `KT-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

/**
 * Resolve a submitted referral code to an active promoter, creating the
 * referral link on first successful attribution.
 *
 * A customer is attributed to exactly one promoter for their lifetime: a
 * later, different code is rejected rather than overwriting.
 */
export async function attributePromoter(params: {
  customerId: Types.ObjectId;
  rawCode: unknown;
  bookingId?: Types.ObjectId;
}): Promise<AttributionResult> {
  const { customerId, rawCode, bookingId } = params;
  const code = normalizeCode(rawCode);

  if (!code) return {};
  if (!(await isPromoterProgramEnabled())) {
    return { code, rejectedReason: 'promoter_program_disabled' };
  }

  const promoter = await findPromoterByCode(code);
  if (!promoter) return { code, rejectedReason: 'unknown_code' };

  const isPromoter =
    promoter.roles?.includes('promoter') || promoter.role === 'promoter';
  if (!isPromoter || promoter.promoterStatus !== 'active') {
    return { code, rejectedReason: 'promoter_inactive' };
  }

  // Self-referral is never commissionable.
  if (promoter._id.equals(customerId)) {
    return { code, rejectedReason: 'self_referral' };
  }

  const existing = await Referral.findOne({ customer: customerId });
  if (existing) {
    if (existing.promoter.equals(promoter._id)) {
      return { code, promoter: existing.promoter, referral: existing._id };
    }
    return { code, rejectedReason: 'already_referred' };
  }

  try {
    const referral = await Referral.create({
      promoter: promoter._id,
      customer: customerId,
      code: toCanonicalCode(code) || code,
      ...(bookingId ? { firstBooking: bookingId } : {}),
    });
    return { code, promoter: referral.promoter, referral: referral._id };
  } catch (err: any) {
    // Unique index on `customer` lost the race with a concurrent booking.
    if (err?.code === DUPLICATE_KEY) {
      const winner = await Referral.findOne({ customer: customerId });
      if (winner?.promoter.equals(promoter._id)) {
        return { code, promoter: winner.promoter, referral: winner._id };
      }
      return { code, rejectedReason: 'already_referred' };
    }
    throw err;
  }
}

/** Round to whole RWF, guarding against float drift. */
function roundRwf(value: number): number {
  return Math.max(0, Math.round(value));
}

export interface CommissionCaptureResult {
  created?: boolean;
  reason?: string;
  commission?: any;
}

/**
 * Credit a promoter for a verified booking payment.
 *
 * Idempotent: the unique index on `booking` means a webhook retry, a manual
 * MoMo approval and a background reconcile cannot double-credit. Repeat calls
 * return the existing row with `created: false`.
 */
export async function captureCommission(params: {
  bookingId: Types.ObjectId | string;
  actorId?: Types.ObjectId | string;
  source?: string;
}): Promise<CommissionCaptureResult> {
  const { bookingId, actorId, source = 'payment_verified' } = params;

  if (!(await isPromoterProgramEnabled())) return { created: false, reason: 'promoter_program_disabled' };

  const booking = await Booking.findById(bookingId);
  if (!booking) return { created: false, reason: 'booking_not_found' };

  // Only paid bookings earn commission.
  if (booking.paymentStatus !== 'paid') {
    return { created: false, reason: 'booking_not_paid' };
  }
  // Free/redemption bookings have no money to commission.
  if (booking.freeTicketUsed || Number(booking.payoutAmount) === 0) {
    return { created: false, reason: 'no_paid_value' };
  }
  if (!booking.promoter) {
    return { created: false, reason: 'no_promoter_attribution' };
  }

  const existing = await PromoterCommission.findOne({ booking: booking._id });
  if (existing) {
    // Already captured, possibly still pending: promote pending -> earned.
    if (existing.status === 'pending') {
      existing.status = 'earned';
      existing.earnedAt = existing.earnedAt || new Date();
      await existing.save();
      return { created: true, commission: existing };
    }
    return { created: false, reason: `already_${existing.status}`, commission: existing };
  }

  // Commission is a share of the net system fee (money the platform actually
  // kept), never of the gross ticket value.
  const baseAmount = Number(booking.netSystemFee) || 0;
  if (baseAmount <= 0) return { created: false, reason: 'no_net_system_fee' };

  const rateSetting = await getSetting<number>(
    PROMOTER_SETTINGS.COMMISSION_RATE,
    PROMOTER_DEFAULT_COMMISSION_RATE
  );
  const rate = Number(rateSetting);
  if (!Number.isFinite(rate) || rate <= 0) {
    return { created: false, reason: 'commission_rate_disabled' };
  }

  const amount = roundRwf((baseAmount * rate) / 100);
  if (amount <= 0) return { created: false, reason: 'commission_amount_zero' };

  try {
    const commission = await PromoterCommission.create({
      promoter: booking.promoter,
      customer: booking.user,
      booking: booking._id,
      referral: booking.referral,
      agency: booking.agency,
      amount,
      currency: RWF,
      baseAmount,
      rate,
      status: 'earned',
      earnedAt: new Date(),
    });

    if (booking.referral) {
      await Referral.updateOne(
        { _id: booking.referral },
        { $inc: { lifetimeValue: amount }, $set: { status: 'converted', convertedAt: new Date() } }
      );
    }

    await AuditLog.create({
      action: 'promoter.commission_earned',
      entityType: 'PromoterCommission',
      entityId: commission._id,
      actor: actorId,
      subject: commission.promoter?.toString(),
      after: { amount, baseAmount, rate, source, booking: booking._id.toString() },
    }).catch(() => {});

    return { created: true, commission };
  } catch (err: any) {
    // Lost the unique-index race: the other caller already captured it.
    if (err?.code === DUPLICATE_KEY) {
      return { created: false, reason: 'already_captured' };
    }
    throw err;
  }
}

/**
 * Reverse a commission when the underlying booking is refunded, cancelled or
 * otherwise no longer paid. Idempotent and safe to call repeatedly.
 */
export async function reverseCommission(params: {
  bookingId: Types.ObjectId | string;
  reason?: string;
  actorId?: Types.ObjectId | string;
}): Promise<CommissionCaptureResult> {
  const { bookingId, reason = 'booking_refunded', actorId } = params;

  const commission = await PromoterCommission.findOne({ booking: bookingId });
  if (!commission) return { created: false, reason: 'no_commission' };
  if (commission.status === 'reversed') {
    return { created: false, reason: 'already_reversed', commission };
  }
  // Money already sent to the promoter is clawed back out of future balance,
  // not deleted — the row stays as an audit record.
  if (commission.status === 'paid') {
    commission.status = 'paid';
    commission.reversalReason = reason;
    await commission.save();
    await AuditLog.create({
      action: 'promoter.commission_clawback_pending',
      entityType: 'PromoterCommission',
      entityId: commission._id,
      actor: actorId,
      subject: commission.promoter?.toString(),
      after: { reason, amount: commission.amount },
    }).catch(() => {});
    return { created: false, reason: 'paid_clawback_pending', commission };
  }

  const previousStatus = commission.status;
  commission.status = 'reversed';
  commission.reversedAt = new Date();
  commission.reversalReason = reason;
  await commission.save();

  if (commission.referral) {
    await Referral.updateOne(
      { _id: commission.referral },
      { $inc: { lifetimeValue: -commission.amount } }
    ).catch(() => {});
  }

  await AuditLog.create({
    action: 'promoter.commission_reversed',
    entityType: 'PromoterCommission',
    entityId: commission._id,
    actor: actorId,
    subject: commission.promoter?.toString(),
    before: { status: previousStatus, amount: commission.amount },
    after: { status: 'reversed', reason },
  }).catch(() => {});

  return { created: true, commission };
}

export interface PromoterEarningsSummary {
  currency: string;
  /** Earned and not yet paid out. */
  availableBalance: number;
  /** Paid out, lifetime. */
  paidTotal: number;
  /** Reversed, lifetime. */
  reversedTotal: number;
  lifetimeEarned: number;
  pendingCount: number;
  paidCount: number;
  reversedCount: number;
  commissionCount: number;
}

/** Aggregate a promoter's commission ledger for dashboard/earnings views. */
export async function getPromoterEarnings(promoterId: Types.ObjectId | string) {
  const rows = await PromoterCommission.aggregate([
    { $match: { promoter: new Types.ObjectId(String(promoterId)) } },
    {
      $group: {
        _id: '$status',
        total: { $sum: '$amount' },
        count: { $sum: 1 },
      },
    },
  ]);

  const byStatus = new Map(rows.map((r) => [r._id as string, { total: r.total, count: r.count }]));
  const earned = byStatus.get('earned') || { total: 0, count: 0 };
  const paid = byStatus.get('paid') || { total: 0, count: 0 };
  const reversed = byStatus.get('reversed') || { total: 0, count: 0 };
  const pending = byStatus.get('pending') || { total: 0, count: 0 };

  return {
    currency: RWF,
    availableBalance: earned.total,
    paidTotal: paid.total,
    reversedTotal: reversed.total,
    lifetimeEarned: earned.total + paid.total,
    pendingCount: pending.count,
    paidCount: paid.count,
    reversedCount: reversed.count,
    commissionCount: earned.count + paid.count,
  } satisfies PromoterEarningsSummary;
}
