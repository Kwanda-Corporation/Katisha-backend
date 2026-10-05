import bcrypt from 'bcryptjs';
import { Types } from 'mongoose';
import { Response } from 'express';
import User from '../models/User';
import Referral from '../models/Referral';
import PromoterCommission from '../models/PromoterCommission';
import PromoterPayout from '../models/PromoterPayout';
import PromoterLinkClick from '../models/PromoterLinkClick';
import AuditLog from '../models/AuditLog';
import Notification from '../models/Notification';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest, optionalAuth, authenticate, authorize } from '../middlewares/auth';
import { generateAccessToken, generateRefreshToken } from '../utils/jwt';
import { toAuthUser } from '../utils/authUser';
import { normalizeRwPhone, rwPhoneLookupVariants } from '../utils/phone';
import {
  generateUniquePromoterCode,
  getPromoterEarnings,
  resolvePromoterByCode,
} from '../services/CommissionService';
import {
  PROMOTER_SETTINGS,
  PROMOTER_DEFAULT_COMMISSION_RATE,
  PROMOTER_MIN_PAYOUT_FLOOR,
  getSetting,
  isPromoterProgramEnabled,
} from '../services/SystemSettingService';
import { queuePayout, processPayout } from '../services/PayoutCommissionService';
import { emitToUser } from '../services/SocketService';

const DUPLICATE_KEY = 11000;

/**
 * Grant the promoter role to a user without demoting their existing roles.
 * `role` (the legacy primary field) is intentionally left alone so an agency
 * admin who also promotes still resolves as their operational role.
 */
async function grantPromoterRole(
  user: any,
  opts: { payoutPhone?: string; acceptedTerms?: boolean; autoApprove?: boolean }
) {
  const roles: string[] = Array.isArray(user.roles) && user.roles.length > 0
    ? [...user.roles]
    : [user.role || 'user'];

  if (!roles.includes('promoter')) roles.push('promoter');
  if (!roles.includes('user')) roles.push('user');
  // Promoter first so it matches the order the signup path writes.
  user.roles = ['promoter', ...roles.filter((r) => r !== 'promoter')];

  // Promote the primary role for plain customer accounts, so anything that only
  // reads `role` (landing-page redirects, legacy checks) sees a promoter.
  // Staff and agency accounts keep their own primary role and rely on `roles[]`.
  if (!user.role || user.role === 'user') user.role = 'promoter';

  user.promoterCode = user.promoterCode || (await generateUniquePromoterCode());
  user.promoterStatus = opts.autoApprove ? 'active' : 'pending';
  if (opts.payoutPhone) user.promoterPayoutPhone = opts.payoutPhone;
  if (opts.acceptedTerms) user.promoterTermsAcceptedAt = new Date();

  await user.save();
}

/**
 * POST /promoter/setup
 *
 * Two shapes:
 *  - Signed in: apply the promoter role to the current account.
 *  - Anonymous: create a new account (name/phone/password) and grant promoter
 *    on it, returning tokens so the client is signed in immediately.
 */
export async function setupPromoter(req: AuthRequest, res: Response) {
  try {
    if (!(await isPromoterProgramEnabled())) {
      return sendError(res, 'The promoter program is currently unavailable', 403);
    }

    const autoApprove = (await getSetting<boolean>(PROMOTER_SETTINGS.AUTO_APPROVE, false)) === true;
    const acceptTerms = req.body?.acceptTerms === true;
    // Optional: only validated when the promoter chose a payout number that
    // differs from their own phone.
    const payoutPhoneRaw = req.body?.payoutPhone ? normalizeRwPhone(req.body.payoutPhone) : undefined;

    if (req.body?.payoutPhone && !payoutPhoneRaw) {
      return sendError(res, 'Enter a valid Rwandan mobile money number');
    }

    /* ---- Signed-in application on an existing account ---- */
    if (req.user) {
      const user = await User.findById(req.user.userId);
      if (!user) return sendError(res, 'Account not found', 404);

      if (user.roles?.includes('promoter') || user.role === 'promoter') {
        // Idempotent: re-submitting the form is not an error.
        return sendSuccess(res, {
          user: toAuthUser(user),
          promoterCode: user.promoterCode,
          promoterStatus: user.promoterStatus,
          alreadyPromoter: true,
        }, 'You are already registered as a promoter');
      }

      if (!acceptTerms) {
        return sendError(res, 'You must accept the promoter terms to continue');
      }

      await grantPromoterRole(user, { payoutPhone: payoutPhoneRaw, acceptedTerms: true, autoApprove });
      await AuditLog.create({
        action: 'promoter.applied',
        entityType: 'User',
        entityId: user._id,
        actor: user._id,
        subject: user.promoterCode,
        after: { status: user.promoterStatus, payoutPhone: Boolean(payoutPhoneRaw) },
      }).catch(() => {});

      return sendSuccess(res, {
        user: toAuthUser(user),
        promoterCode: user.promoterCode,
        promoterStatus: user.promoterStatus,
        commissionRate: Number(
          await getSetting<number>(PROMOTER_SETTINGS.COMMISSION_RATE, PROMOTER_DEFAULT_COMMISSION_RATE)
        ),
      }, 'Promoter application received');
    }

    /* ---- Anonymous signup: create the account ---- */
    const { name, phone, password } = req.body || {};
    const normalizedPhone = normalizeRwPhone(phone);

    if (!name || !String(phone ?? '').trim() || !password) {
      return sendError(res, 'Name, phone and password are required');
    }
    if (String(password).length < 8) {
      return sendError(res, 'Password must be at least 8 characters');
    }
    if (!normalizedPhone) {
      return sendError(res, 'Enter a valid Rwandan phone number, for example 788000007 or 0788000007');
    }
    if (!acceptTerms) {
      return sendError(res, 'You must accept the promoter terms to continue');
    }

    // Match every stored spelling of the number so a legacy row saved as
    // `+250788000007` or `0788000007` still blocks a duplicate signup.
    const existing = await User.findOne({
      $or: [{ phone: { $in: rwPhoneLookupVariants(normalizedPhone) } }, { username: normalizedPhone }],
    });
    if (existing) {
      return sendError(
        res,
        'An account already uses this phone number. Sign in and apply from your account instead.',
        409
      );
    }

    const hashedPassword = await bcrypt.hash(String(password), 12);
    // Matches the register flow: the username is derived from the phone digits.
    const username = normalizedPhone;

    let user;
    try {
      user = await User.create({
        username,
        password: hashedPassword,
        name: String(name).trim(),
        phone: normalizedPhone,
        // The promoter role is the account's primary role. `user` stays in the
        // list so they can still book tickets; `role` alone decides the landing
        // page for people arriving at `/` while signed in.
        role: 'promoter',
        roles: ['promoter', 'user'],
        language: req.body?.language || 'en',
        promoterCode: await generateUniquePromoterCode(),
        promoterStatus: autoApprove ? 'active' : 'pending',
        promoterTermsAcceptedAt: new Date(),
        ...(payoutPhoneRaw ? { promoterPayoutPhone: payoutPhoneRaw } : {}),
      });
    } catch (err: any) {
      if (err?.code === DUPLICATE_KEY) {
        return sendError(res, 'An account already uses this phone number', 409);
      }
      throw err;
    }

    // A brand-new account can transact straight away.
    user.isActive = true;
    const payload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(payload);
    const refreshToken = generateRefreshToken(payload);
    user.refreshToken = refreshToken;
    await user.save();

    await AuditLog.create({
      action: 'promoter.registered',
      entityType: 'User',
      entityId: user._id,
      actor: user._id,
      subject: user.promoterCode,
      after: { status: user.promoterStatus },
    }).catch(() => {});

    return sendSuccess(res, {
      user: toAuthUser(user),
      promoterCode: user.promoterCode,
      promoterStatus: user.promoterStatus,
      accessToken,
      refreshToken,
      commissionRate: Number(
        await getSetting<number>(PROMOTER_SETTINGS.COMMISSION_RATE, PROMOTER_DEFAULT_COMMISSION_RATE)
      ),
    }, 'Promoter account created', 201);
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to register as a promoter', 500);
  }
}

/** Shared guard: the caller must hold the promoter role. */
function requirePromoter(req: AuthRequest, res: Response) {
  if (!req.user) {
    sendError(res, 'Authentication required', 401);
    return false;
  }
  const roles = Array.isArray(req.user.roles) && req.user.roles.length > 0
    ? req.user.roles
    : [req.user.role];
  if (!roles.includes('promoter')) {
    sendError(res, 'This endpoint is for promoters only', 403);
    return false;
  }
  return true;
}

/** GET /promoter/profile — the promoter's public details + payout target. */
export async function getPromoterProfile(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const user = await User.findById(req.user!.userId)
      .select('name phone promoterCode promoterStatus promoterPayoutPhone promoterTermsAcceptedAt roles role')
      .lean();
    if (!user) return sendError(res, 'Account not found', 404);

    const [commissionRate] = await Promise.all([
      getSetting<number>(PROMOTER_SETTINGS.COMMISSION_RATE, PROMOTER_DEFAULT_COMMISSION_RATE),
    ]);

    return sendSuccess(res, {
      name: user.name,
      phone: user.phone,
      promoterCode: user.promoterCode,
      status: user.promoterStatus,
      payoutPhone: user.promoterPayoutPhone || user.phone,
      hasCustomPayoutPhone: Boolean(user.promoterPayoutPhone),
      termsAcceptedAt: user.promoterTermsAcceptedAt,
      commissionRate: Number(commissionRate),
      minPayout: PROMOTER_MIN_PAYOUT_FLOOR,
    });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to load promoter profile', 500);
  }
}

/** PATCH /promoter/profile — update the payout number. */
export async function updatePromoterProfile(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const payoutPhoneRaw = normalizeRwPhone(req.body?.payoutPhone);
    if (!payoutPhoneRaw) {
      return sendError(res, 'Enter a valid Rwandan mobile money number, for example 788000007 or 0788000007');
    }

    const user = await User.findById(req.user!.userId);
    if (!user) return sendError(res, 'Account not found', 404);
    if (user.promoterStatus === 'suspended') {
      return sendError(res, 'Your promoter account is suspended, so the payout number cannot be changed', 403);
    }

    const before = user.promoterPayoutPhone;
    user.promoterPayoutPhone = payoutPhoneRaw;
    await user.save();

    await AuditLog.create({
      action: 'promoter.payout_phone_changed',
      entityType: 'User',
      entityId: user._id,
      actor: user._id,
      before: { payoutPhone: before || null },
      after: { payoutPhone: payoutPhoneRaw },
    }).catch(() => {});

    return sendSuccess(res, { payoutPhone: payoutPhoneRaw }, 'Payout number updated');
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to update profile', 500);
  }
}

/** POST /promoter/track-click — public; a visitor opened a promoter's link. */
export async function trackLinkClick(req: any, res: Response) {
  try {
    const rawCode = String(req.body?.code || '').trim().slice(0, 32);
    if (!rawCode) return sendError(res, 'A referral code is required');
    const canonical = rawCode.toUpperCase();
    const promoter = await User.findOne({
      promoterCode: new RegExp(`^${canonical.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      roles: 'promoter',
      promoterStatus: 'active',
    }).select('_id promoterCode');
    if (!promoter) return sendSuccess(res, null, 'Ignored');
    await PromoterLinkClick.create({
      promoter: promoter._id,
      code: canonical,
      ip: req.ip,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
    });
    return sendSuccess(res, null, 'Tracked');
  } catch (error: any) {
    return sendError(res, 'Failed to track click', 500);
  }
}

/** GET /promoter/stats — dashboard counters. */
export async function getPromoterStats(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const promoterId = new Types.ObjectId(String(req.user!.userId));
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const [earnings, referralCount, convertedCount, pendingEarnings, monthlyAgg, recentCommissions, linkClicks] =
      await Promise.all([
        getPromoterEarnings(promoterId),
        Referral.countDocuments({ promoter: promoterId }),
        Referral.countDocuments({ promoter: promoterId, status: 'converted' }),
        PromoterCommission.aggregate([
          {
            $match: {
              promoter: promoterId,
              status: 'earned',
              earnedAt: { $gte: startOfMonth },
            },
          },
          { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
        ]),
        PromoterCommission.aggregate([
          { $match: { promoter: promoterId, status: { $in: ['earned', 'paid'] } } },
          {
            $group: {
              _id: { year: { $year: '$earnedAt' }, month: { $month: '$earnedAt' } },
              total: { $sum: '$amount' },
            },
          },
          { $sort: { '_id.year': 1, '_id.month': 1 } },
        ]),
        PromoterCommission.find({ promoter: promoterId })
          .sort({ createdAt: -1 })
          .limit(5)
          .select('amount status earnedAt booking')
          .populate('booking', 'referenceCode travelDate')
          .lean(),
        PromoterLinkClick.countDocuments({ promoter: promoterId }),
      ]);

    const monthly = monthlyAgg.length > 0
      ? Number(monthlyAgg[monthlyAgg.length - 1].total)
      : 0;
    const monthEarnings = pendingEarnings[0]?.total || 0;

    const available = Number(earnings.availableBalance || 0);

    return sendSuccess(res, {
      earnings,
      referrals: {
        total: referralCount,
        converted: convertedCount,
        conversionRate: referralCount > 0
          ? Math.round((convertedCount / referralCount) * 100)
          : 0,
      },
      linkClicks,
      thisMonth: { total: monthEarnings, count: pendingEarnings[0]?.count || 0 },
      trend: monthlyAgg.map((m: any) => ({
        year: m._id.year,
        month: m._id.month,
        total: m.total,
      })),
      recentCommissions: recentCommissions,
      // There is no threshold — anything above zero is paid out automatically.
      minPayout: PROMOTER_MIN_PAYOUT_FLOOR,
      canRequestPayout: available >= PROMOTER_MIN_PAYOUT_FLOOR,
    });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to load promoter stats', 500);
  }
}

/** GET /promoter/referrals — the promoter's referred customers. */
export async function listPromoterReferrals(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const promoterId = new Types.ObjectId(String(req.user!.userId));
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const filter: any = { promoter: promoterId };
    if (req.query.status) filter.status = String(req.query.status);

    const [referrals, total] = await Promise.all([
      Referral.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('customer', 'name phone')
        .lean(),
      Referral.countDocuments(filter),
    ]);

    return sendSuccess(res, {
      referrals: referrals.map((r: any) => ({
        id: r._id,
        customer: r.customer
          ? { name: r.customer.name, phone: maskPhone(r.customer.phone) }
          : null,
        status: r.status,
        lifetimeValue: r.lifetimeValue,
        createdAt: r.createdAt,
      })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to load referrals', 500);
  }
}

/** GET /promoter/earnings — commission ledger, paginated. */
export async function listPromoterEarnings(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const promoterId = new Types.ObjectId(String(req.user!.userId));
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const filter: any = { promoter: promoterId };
    if (req.query.status) filter.status = String(req.query.status);

    const [commissions, total, summary] = await Promise.all([
      PromoterCommission.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('booking', 'referenceCode travelDate')
        .lean(),
      PromoterCommission.countDocuments(filter),
      getPromoterEarnings(promoterId),
    ]);

    return sendSuccess(res, {
      earnings: summary,
      commissions: commissions.map((c: any) => ({
        id: c._id,
        amount: c.amount,
        currency: c.currency,
        rate: c.rate,
        baseAmount: c.baseAmount,
        status: c.status,
        earnedAt: c.earnedAt,
        paidAt: c.paidAt,
        reversedAt: c.reversedAt,
        booking: c.booking
          ? {
              referenceCode: c.booking.referenceCode,
              travelDate: c.booking.travelDate,
            }
          : null,
      })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to load earnings', 500);
  }
}

/** GET /promoter/payouts — payout history. */
export async function listPromoterPayouts(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const promoterId = new Types.ObjectId(String(req.user!.userId));
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));

    const filter: any = { promoter: promoterId };
    const [payouts, total] = await Promise.all([
      PromoterPayout.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      PromoterPayout.countDocuments(filter),
    ]);

    return sendSuccess(res, {
      payouts: payouts.map((p: any) => ({
        id: p._id,
        reference: p.reference,
        amount: p.amount,
        currency: p.currency,
        status: p.status,
        phone: maskPhone(p.phone),
        commissionCount: p.commissionCount,
        failureReason: p.failureReason,
        createdAt: p.createdAt,
        processedAt: p.processedAt,
      })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to load payouts', 500);
  }
}

/**
 * POST /promoter/payouts/request
 *
 * Manual trigger for promoters who do not want to wait for the automatic run.
 * Payouts happen automatically, so this is a convenience, not the primary path.
 */
export async function requestPromoterPayout(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const promoterId = new Types.ObjectId(String(req.user!.userId));
    const [user, summary] = await Promise.all([
      User.findById(req.user!.userId).select('promoterStatus promoterPayoutPhone phone'),
      getPromoterEarnings(promoterId),
    ]);

    if (!user) return sendError(res, 'Account not found', 404);
    if (user.promoterStatus !== 'active') {
      return sendError(res, 'Your promoter account is not active yet', 403);
    }

    const amount = Number(summary.availableBalance || 0);
    // Any balance above zero can be withdrawn — there is no minimum.
    if (amount < PROMOTER_MIN_PAYOUT_FLOOR) {
      return sendError(res, 'No earnings available to pay out', 400);
    }

    const payout = await queuePayout({
      promoterId,
      actorId: new Types.ObjectId(String(req.user!.userId)),
      source: 'manual',
    });

    if (!payout) {
      const inFlight = await PromoterPayout.findOne({
        promoter: promoterId,
        status: { $in: ['pending', 'processing'] },
      });
      return sendError(
        res,
        inFlight ? 'You already have a payout in progress' : 'No earnings available to pay out',
        inFlight ? 409 : 400
      );
    }

    // Send it now rather than leaving it queued: the whole promise of the
    // promoter programme is that a balance is paid automatically, so a manual
    // request that then waits up to a full sweep interval looks broken to the
    // promoter watching the dashboard. The payout row is already claimed, so
    // process that row instead of queueing a second one.
    const result = await processPayout(payout._id);

    return sendSuccess(res, {
      payout: {
        id: payout._id,
        reference: payout.reference,
        amount: payout.amount,
        status: result?.status ?? payout.status,
        phone: maskPhone(payout.phone),
        failureReason: result?.error,
      },
    }, result?.status === 'paid' ? 'Payout sent' : 'Payout requested');
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to request payout', 500);
  }
}

/** Resolve a referral code for a logged-in customer (pre-booking validation). */
export async function validateReferralCode(req: AuthRequest, res: Response) {
  try {
    const code = String(req.query.code ?? '').trim().toUpperCase().replace(/[\s-]+/g, '');
    if (!code) return sendError(res, 'A referral code is required');

    if (!(await isPromoterProgramEnabled())) {
      return sendError(res, 'The promoter program is currently unavailable', 403);
    }

    // Shared resolver: codes are displayed hyphenated (`KT-A1B2C3`) but typed
    // without one, and an exact match on the stripped string missed every real
    // code. Attribution already used this lookup, so the two now agree.
    const promoter = await resolvePromoterByCode(code);
    if (!promoter) return sendError(res, 'That promoter code was not found', 404);

    const isPromoter =
      promoter.roles?.includes('promoter') || promoter.role === 'promoter';
    if (!isPromoter || promoter.promoterStatus !== 'active') {
      return sendError(res, 'That promoter is not currently active', 400);
    }

    if (req.user && promoter._id.equals(req.user.userId)) {
      return sendError(res, 'You cannot use your own promoter code', 400);
    }

    const existing = req.user
      ? await Referral.findOne({ customer: req.user.userId }).select('promoter')
      : null;
    if (existing && !existing.promoter.equals(promoter._id)) {
      return sendError(res, 'Your account is already linked to another promoter', 409);
    }

    return sendSuccess(res, { code, valid: true, alreadyLinked: Boolean(existing) });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to validate code', 500);
  }
}

/** GET /promoter/commissions/:bookingId — attribution detail for support. */
export async function getBookingCommission(req: AuthRequest, res: Response) {
  if (!requirePromoter(req, res)) return;
  try {
    const commission = await PromoterCommission.findOne({
      booking: req.params.bookingId,
      promoter: req.user!.userId,
    })
      .populate('booking', 'referenceCode paymentStatus netSystemFee payoutAmount')
      .lean();
    if (!commission) return sendError(res, 'No commission found for that booking', 404);

    return sendSuccess(res, {
      commission: {
        amount: commission.amount,
        baseAmount: commission.baseAmount,
        rate: commission.rate,
        status: commission.status,
        booking: commission.booking,
      },
    });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to load commission', 500);
  }
}

/** GET /promoter/applications — admin queue of pending promoter applications. */
export async function listPromoterApplications(req: AuthRequest, res: Response) {
  if (!req.user) return sendError(res, 'Authentication required', 401);
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const status = req.query.status ? String(req.query.status) : 'pending';

    const filter: any = { roles: 'promoter' };
    if (status !== 'all') filter.promoterStatus = status;

    const [users, total] = await Promise.all([
      User.find(filter)
        .select('name phone promoterCode promoterStatus promoterTermsAcceptedAt createdAt')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    const referralCounts = await Referral.aggregate([
      { $match: { promoter: { $in: users.map((u: any) => u._id) } } },
      { $group: { _id: '$promoter', count: { $sum: 1 } } },
    ]);
    const referralCountByPromoter = new Map<string, number>(
      referralCounts.map((r: any) => [String(r._id), r.count]),
    );

    return sendSuccess(res, {
      applications: users.map((u: any) => ({
        id: u._id,
        name: u.name,
        phone: maskPhone(u.phone),
        promoterCode: u.promoterCode,
        status: u.promoterStatus,
        termsAcceptedAt: u.promoterTermsAcceptedAt,
        createdAt: u.createdAt,
        referralCount: referralCountByPromoter.get(String(u._id)) ?? 0,
      })),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to load applications', 500);
  }
}

/** PATCH /promoter/applications/:id — approve or suspend an application. */
export async function reviewPromoterApplication(req: AuthRequest, res: Response) {
  if (!req.user) return sendError(res, 'Authentication required', 401);
  try {
    const { status, reason } = req.body || {};
    if (!['active', 'suspended', 'pending'].includes(status)) {
      return sendError(res, 'Status must be active, suspended or pending');
    }

    const user = await User.findById(req.params.id);
    if (!user) return sendError(res, 'Promoter not found', 404);
    if (!user.roles?.includes('promoter')) {
      return sendError(res, 'That account is not a promoter', 400);
    }

    const before = user.promoterStatus;
    user.promoterStatus = status;
    user.promoterSuspendedReason = status === 'suspended' ? reason || 'Suspended by admin' : undefined;
    await user.save();

    await AuditLog.create({
      action: 'promoter.application_reviewed',
      entityType: 'User',
      entityId: user._id,
      actor: req.user.userId,
      subject: user.promoterCode,
      before: { status: before },
      after: { status, reason: reason || null },
      ip: req.ip,
    }).catch(() => {});

    if (status === 'active') {
      await Notification.create({
        user: user._id,
        type: 'announcement',
        title: 'Promoter account approved',
        message: 'You can now share your promoter code and start earning.',
      }).catch(() => {});
    } else if (status === 'suspended') {
      await Notification.create({
        user: user._id,
        type: 'announcement',
        title: 'Promoter account suspended',
        message: user.promoterSuspendedReason,
      }).catch(() => {});
    }

    return sendSuccess(res, { id: user._id, status: user.promoterStatus }, 'Application updated');
  } catch (error: any) {
    return sendError(res, error.message || 'Failed to update application', 500);
  }
}

/** Mask all but the last 4 digits of a phone number. */
function maskPhone(phone?: string): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) return digits;
  return `${'*'.repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}
