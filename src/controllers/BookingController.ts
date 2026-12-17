import { Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import Booking from '../models/Booking';
import User from '../models/User';
import Route from '../models/Route';
import Agency from '../models/Agency';
import Payment from '../models/Payment';

import Ticket from '../models/Ticket';
import DepartureBlock from '../models/DepartureBlock';
import Notification from '../models/Notification';
import Referral from '../models/Referral';
import SystemSetting from '../models/SystemSetting';
import AuditLog from '../models/AuditLog';
import { sendSuccess, sendError } from '../utils/response';
import { ticketQuote, mnoFromPaymentMethod, serviceFeeFor, TICKET_PRICING, CASH_RESERVATION_FEE } from '../utils/serviceFee';
import { AuthRequest } from '../middlewares/auth';
import { generateReferenceCode, generateBookingRef } from '../utils/generateRef';
import { generateAccessToken, generateRefreshToken } from '../utils/jwt';
import { paymentService } from '../services/PaymentService';
import { attributePromoter, reverseCommission } from '../services/CommissionService';
import { captureCommissionAndSettle } from '../services/PayoutCommissionService';

import { getKigaliDateStr, getKigaliTimeMinutes } from '../utils/time';
import {
  convertFromRwf,
  countryFromLocale,
  countryFromPhone,
  dialPrefixForCountry,
  fxTable,
  methodForProvider,
  normalizeCountryCode,
  normalizePhoneForCountry,
  rwfPerUnit,
} from '../utils/paymentLocations';
import { getPaymentCountries, findProviderOption, findProviderByMethod } from '../services/PaymentOptionsService';
import { detectPaymentNetwork, paymentMethodForNetwork } from '../utils/paymentNetwork';
import { generateSecureTicket } from '../utils/ticket';
import { generateTicketImage } from '../utils/ticketImage';
import { generateReceiptImage } from '../utils/receiptImage';
import {
  nationalityByCode,
  resolveDestinationCountry,
} from '../data/travelRequirements';
import {
  agencyFilterForAgent,
  agentClaimFilter,
  agentsForBooking,
} from '../utils/agentVisibility';
import { emitToAgency, emitToUser, emitPaymentStatus } from '../services/SocketService';
import { notifyAgentsBookingPaid, notifyAgentsBookingClosed } from '../services/AgentNotifier';
import { uploadImage, uploadBuffer } from '../services/CloudinaryService';
import path from 'path';
import { env } from '../config/env';

/**
 * A client may supply its own booking reference. This lets the mobile app keep
 * tracking a booking even when the create request times out after pawaPay has
 * already pushed the "to pay" prompt. Only the canonical format is accepted and
 * collisions fall back to a server-generated code, so this cannot be used to
 * guess or overwrite somebody else's booking.
 */
async function resolveBookingReference(input: unknown): Promise<string> {
  if (typeof input === 'string' && /^BOK-[A-Z0-9]{4}-[A-Z0-9]{8}$/.test(input)) {
    const taken = await Booking.exists({ referenceCode: input });
    if (!taken) return input;
  }
  return generateBookingRef();
}

/**
 * Agents that are not bound to an agency never join the `agency:<id>` socket
 * room, so events sent there never reach them. This direct fan-out keeps their
 * feeds live too; agency-bound agents are skipped because the room already
 * delivered the event.
 */
async function emitToIndependentAgents(
  agencyId: any,
  event: string,
  data: Record<string, unknown>,
  exceptUserId?: any,
): Promise<void> {
  try {
    const audience = await agentsForBooking(agencyId);
    for (const agent of audience) {
      if (agent.agency) continue;
      if (exceptUserId && String(agent._id) === String(exceptUserId)) continue;
      emitToUser(String(agent._id), event, data);
    }
  } catch (err) {
    // Real-time delivery is best-effort and must never fail the request.
    console.warn('Independent agent event fan-out failed:', err);
  }
}

async function getPayoutConfig() {
  const phoneSetting = await SystemSetting.findOne({ key: 'system_payout_phone' });
  return {
    phone: ((phoneSetting?.value as string) || '').trim(),
    method: 'mom' as const,
  };
}

/** Round to 2 decimals for stored settlement figures. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Full customer-facing total for a booking (ticket + all fees), matching the
 * amount shown on the website and charged/collected at the station.
 */
function getBookingCustomerTotal(booking: any): number {
  const customerTotal = Number(booking?.pricing?.customerTotal || 0);
  if (customerTotal > 0) return customerTotal;
  return (
    Number(booking?.totalAmount || 0) +
    Number(booking?.systemFee || 0) +
    Number(booking?.paymentFee || 0)
  );
}

/** Human-readable payment channel for the receipt. */
function paymentMethodLabel(method?: string): string {
  switch (method) {
    case 'mom':
      return 'MTN MoMo';
    case 'airtel':
      return 'Airtel Money';
    case 'mpesa':
      return 'M-Pesa';
    case 'cash':
      return 'Payment on arrival';
    default:
      return 'Mobile Money';
  }
}

/**
 * Generates (once) the booking receipt the passenger can always fall back on,
 * even before an agent issues a physical ticket. Saved on the booking so the
 * app and the web dashboard can display it without regenerating.
 */
async function ensureBookingReceipt(booking: any): Promise<string | undefined> {
  if (booking.receiptImage) return booking.receiptImage;

  try {
    const agencyName =
      booking.agency?.name ||
      (booking.agency ? (await Agency.findById(booking.agency).select('name'))?.name : undefined) ||
      'Katisha';

    const receipt = await generateReceiptImage({
      referenceCode: booking.referenceCode,
      origin: booking.origin,
      destination: booking.destination,
      travelDate: new Date(booking.travelDate).toISOString().split('T')[0],
      travelTime: booking.travelTime,
      seats: booking.seats,
      seatNumbers: booking.seatNumbers,
      totalAmount: getBookingCustomerTotal(booking),
      passengerName:
        booking.passengerDetails?.[0]?.name ||
        booking.guestName ||
        'Passenger',
      passengerPhone:
        booking.passengerDetails?.[0]?.phone ||
        booking.guestPhone ||
        booking.contactPhone ||
        '',
      agencyName,
      paymentMethod: paymentMethodLabel(booking.paymentMethod),
      payOnArrival:
        booking.paymentChannel === 'cash_at_station' ||
        booking.paymentMethod === 'cash',
    });

    const url = await uploadBuffer(
      receipt.buffer,
      `receipt-${booking.referenceCode}-${Date.now()}.png`
    );
    await Booking.findByIdAndUpdate(booking._id, { receiptImage: url });
    booking.receiptImage = url;
    return url;
  } catch (err) {
    console.error('Receipt generation failed (non-fatal):', err);
    return undefined;
  }
}

/**
 * Generates and stores the ticket for a booking, then emits the "ticket_uploaded"
 * event. Only called once a booking is genuinely paid (free tickets, the simulated
 * dev env, or a pawaPay deposit verified as COMPLETED in trackBooking) — never on
 * payment initiation.
 */
export async function issueTicketForBooking(booking: any, payment: any): Promise<void> {
  const agency = booking.agency?.name ? booking.agency : (await Agency.findById(booking.agency));
  const route = booking.route?.origin ? booking.route : (await Route.findById(booking.route));

  const ticketData = await generateTicketImage({
    referenceCode: booking.referenceCode,
    origin: booking.origin,
    destination: booking.destination,
    pickupPoint: booking.pickupPoint,
    travelDate: new Date(booking.travelDate).toISOString().split('T')[0],
    travelTime: booking.travelTime,
    seats: booking.seats,
    seatNumbers: booking.seatNumbers,
    totalAmount: getBookingCustomerTotal(booking),
    passengerName: booking.passengerDetails?.[0]?.name || booking.guestName || 'Passenger',
    passengerPhone: booking.passengerDetails?.[0]?.phone || booking.guestPhone || '',
    agencyName: agency?.name || 'Katisha',
    paymentRef: payment?._id?.toString(),
    estimatedDuration: route?.estimatedDuration,
  });

  const ticketFileName = `ticket-${booking.referenceCode}-${Date.now()}`;
  const ticketImageUrl = await uploadBuffer(ticketData.buffer, ticketFileName);

  let ticket = await Ticket.findOne({ booking: booking._id });
  if (ticket) {
    ticket.imageUrl = ticketImageUrl;
    ticket.watermarkUrl = ticketImageUrl;
    ticket.qrCode = ticketData.hash;
    ticket.hash = ticketData.hash;
    await ticket.save();
  } else {
    ticket = await Ticket.create({
      booking: booking._id,
      imageUrl: ticketImageUrl,
      watermarkUrl: ticketImageUrl,
      qrCode: ticketData.hash,
      hash: ticketData.hash,
    });
  }

  await Booking.findByIdAndUpdate(booking._id, {
    ticketImage: ticketImageUrl,
    ticketHash: ticketData.hash,
  });
  booking.ticketImage = ticketImageUrl;
  booking.ticketHash = ticketData.hash;

  // The receipt is independent of the physical ticket: the passenger always
  // has proof of payment, even before the agent uploads the ticket photo.
  const bookingSnapshot =
    typeof booking.toObject === 'function' ? booking.toObject() : booking;
  await ensureBookingReceipt({ ...bookingSnapshot, agency });

  const isUnpaidCashReservation =
    (booking.paymentChannel === 'cash_at_station' ||
      booking.paymentMethod === 'cash') &&
    booking.paymentStatus !== 'paid';
  if (booking.user && !isUnpaidCashReservation) {
    emitToUser(booking.user.toString(), 'ticket_uploaded', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
      ticketImage: ticketImageUrl,
    });
  }
}

function getEffectiveTicketPrice(route: any, _destination: string): number {
  return Number(route.price);
}

/**
 * Same-day bookings are allowed, but only while a departure still remains.
 * Past dates are refused outright, and for today the chosen departure must not
 * already have left (Kigali wall-clock). Returns an error message or null.
 */
function validateBookableDateTime(travelDate: string, travelTime: string): string | null {
  const dateStr = String(travelDate).slice(0, 10);
  const todayStr = getKigaliDateStr();
  if (dateStr < todayStr) {
    return 'Travel date must be today or later. Please choose a valid date.';
  }
  if (dateStr === todayStr) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(travelTime));
    if (!match) return 'Invalid departure time.';
    const departureMinutes = Number(match[1]) * 60 + Number(match[2]);
    if (departureMinutes <= getKigaliTimeMinutes()) {
      return 'That departure has already left. Please choose a later time today or another date.';
    }
  }
  return null;
}

export async function createBooking(req: AuthRequest, res: Response) {
  try {
    const {
      routeId, agencyId, origin, pickupPoint, destination,
      travelDate, travelTime, seats, passengerDetails,
      paymentMethod, phone,
      isBulkBooking, purpose, pickupDistrict, pickupDescription, contactPhone,
      paymentProvider, paymentCountry,
    } = req.body;

    const requestedChannel = String(req.body.paymentChannel || 'pawapay_online');
    const paymentChannel: 'pawapay_online' | 'cash_at_station' =
      requestedChannel === 'cash_at_station' ? 'cash_at_station' : 'pawapay_online';
    const isCash = paymentChannel === 'cash_at_station';
    const journeyType = 'east_africa' as const;

    if (!req.user) {
      return sendError(res, 'You must be logged in to create a booking', 401);
    }

    if (!routeId || !agencyId || !origin || !destination || !travelDate || !travelTime || !seats || !phone) {
      return sendError(res, 'Missing required booking fields');
    }
    if (!isCash && !paymentMethod) {
      return sendError(res, 'Missing required booking fields');
    }

    // Resolve the selected country/provider against pawaPay's active options.
    const requestedCountry = normalizeCountryCode(paymentCountry) || 'RWA';
    let providerSelection = !isCash && paymentProvider
      ? await findProviderOption(requestedCountry, paymentProvider)
      : null;
    if (!isCash && paymentProvider && !providerSelection) {
      return sendError(
        res,
        'That payment option is not available in the selected country. Please pick another one.',
        400,
      );
    }

    // The network encoded in the paying phone number is authoritative. This
    // corrects a stale/default client selection (e.g. MTN while the passenger
    // entered an Airtel number) before the deposit is initiated.
    const detectedNetwork = !isCash
      ? detectPaymentNetwork(String(phone || ''), providerSelection?.country.code || requestedCountry)
      : null;
    if (detectedNetwork) {
      const detectedMethod = paymentMethodForNetwork(detectedNetwork);
      const currentMethod = String(providerSelection?.provider.method || paymentMethod || '').toLowerCase();
      const canUseDetected =
        !providerSelection || currentMethod === 'mom' || currentMethod === 'airtel';
      if (canUseDetected && (!providerSelection || currentMethod !== detectedMethod)) {
        const matchingProvider = await findProviderByMethod(
          providerSelection?.country.code || requestedCountry,
          detectedMethod,
        );
        if (matchingProvider) providerSelection = matchingProvider;
      }
    }

    const paymentCountryCode = providerSelection?.country.code || requestedCountry;
    const paymentCurrency = providerSelection?.provider.currency || 'RWF';
    const phonePrefix = providerSelection?.country.prefix || dialPrefixForCountry(requestedCountry) || '250';
    const resolvedProvider = isCash ? undefined : providerSelection?.provider.provider;
    const resolvedMethod = isCash
      ? 'cash'
      : (providerSelection?.provider.method
        || (detectedNetwork ? paymentMethodForNetwork(detectedNetwork) : paymentMethod));

    // Fetch authenticated user's profile for ticket data
    const userProfile = await User.findById(req.user.userId).select('name phone');
    const passengerName = userProfile?.name || 'Passenger';
    const passengerPhone = normalizePhoneForCountry(
      String(phone || '') || String(userProfile?.phone || ''),
      phonePrefix,
    );

    const route = await Route.findById(routeId);
    if (!route) return sendError(res, 'Route not found', 404);

    const agency = await Agency.findById(agencyId);
    if (!agency) return sendError(res, 'Agency not found', 404);

    // Verify route is active
    if (route.status !== 'active') {
      return sendError(res, 'This route is no longer available', 400);
    }

    // Verify departure time exists for this route
    if (route.departureTimes && route.departureTimes.length > 0) {
      if (!route.departureTimes.includes(travelTime)) {
        return sendError(res, 'Selected departure time is not available for this route', 400);
      }
    }

    // Verify the agency matches the route
    if (route.agency.toString() !== agencyId) {
      return sendError(res, 'Agency does not match this route', 400);
    }

    const checkDate = new Date(travelDate);
    checkDate.setHours(0, 0, 0, 0);
    const isBlocked = await DepartureBlock.findOne({
      agency: agencyId,
      route: routeId,
      travelDate: checkDate,
      travelTime,
    });
    if (isBlocked) {
      return sendError(res, 'Bookings for this departure have been closed. Please choose another available departure time.', 400);
    }

    // Same-day travel is allowed while a departure remains; past dates aren't.
    const dateTimeError = validateBookableDateTime(travelDate, travelTime);
    if (dateTimeError) {
      return sendError(res, dateTimeError, 400);
    }

    const seatNumbers = req.body.seatNumbers?.length ? req.body.seatNumbers : Array.from({ length: seats }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 4))}${(i % 4) + 1}`);

    // Backend determines the ticket price — never trust the frontend
    const effectivePrice = getEffectiveTicketPrice(route, destination);
    const totalAmount = effectivePrice * seats;
    const referenceCode = await resolveBookingReference(req.body?.referenceCode);
    const nationalityInput = String(
      req.body?.nationalityCode || req.body?.nationality || '',
    ).trim();
    const nationality = nationalityInput ? nationalityByCode(nationalityInput) : undefined;
    if (nationalityInput && !nationality) {
      return sendError(res, 'Please choose a valid nationality', 400);
    }
    const destCountry = resolveDestinationCountry(route.countries, destination);

    // Deterministic quote: service fee = 3.5% of the ticket value, processing fee
    // covers BOTH the pawaPay deposit and payout fees, and the settlement check
    // guarantees the service fee is never eaten by transaction costs.
    // Group discount: 5% off total for > 2 tickets, only when tx costs + income stay safe.
    const quote = ticketQuote({
      ticketPrice: totalAmount,
      depositMno: isCash ? 'MTN' : mnoFromPaymentMethod(resolvedMethod),
      payoutMno: 'MTN',
      seats,
    });
    let systemFee = quote.service_fee;
    let agencyAmount = totalAmount;
    let payAmount = quote.total_price;
    let paymentFee = quote.processing_fee;
    let discount = quote.discount;
    let totalBeforeDiscount = quote.total_before_discount;

    if (isCash) {
      // Cash is collected at the bus station: the online quote plus a 1,000 RWF
      // reservation-risk fee. There are no online transaction costs, so the
      // amount above the ticket fare is recorded as system fee.
      payAmount = quote.total_price + CASH_RESERVATION_FEE;
      systemFee = payAmount - totalAmount;
      agencyAmount = totalAmount;
      paymentFee = 0;
      discount = quote.discount;
      totalBeforeDiscount = quote.total_before_discount + CASH_RESERVATION_FEE;
    }

    if (req.body.useFreeTicket && req.user) {
      const user = await User.findById(req.user.userId);
      if (user && user.freeTickets > 0) {
        user.freeTickets -= 1;
        await user.save();
        systemFee = 0;
        agencyAmount = totalAmount;
        payAmount = 0;
        paymentFee = 0;
        discount = 0;
        totalBeforeDiscount = 0;
      }
    }

    const payoutConfig = await getPayoutConfig();
    const depositFee = (!isCash && payAmount > 0) ? quote.settlement.deposit_fee : 0;
    const payoutAmount = agencyAmount;
    const netSystemFee = payAmount > 0
      ? (isCash ? round2(systemFee) : round2(quote.settlement.service_fee_kept))
      : 0;
    // Customer-facing amount in their own currency; RWF stays the ledger.
    const paymentAmount = convertFromRwf(payAmount, paymentCurrency);
    const fxRate = rwfPerUnit(paymentCurrency);

    const providerMin = providerSelection?.provider.minAmount;
    const providerMax = providerSelection?.provider.maxAmount;
    if (!isCash && paymentAmount > 0 && providerMin != null && paymentAmount < providerMin) {
      return sendError(
        res,
        `The minimum amount for ${providerSelection!.provider.name} is ${providerMin} ${paymentCurrency}. Please choose another payment option.`,
        400,
      );
    }
    if (!isCash && paymentAmount > 0 && providerMax != null && paymentAmount > providerMax) {
      return sendError(
        res,
        `The maximum amount for ${providerSelection!.provider.name} is ${providerMax} ${paymentCurrency}. Please choose another payment option.`,
        400,
      );
    }

    // Backend validation: customerTotal must cover ticket + Katisha fee + transaction fee
    if (payAmount > 0) {
      const requiredMin = totalAmount + systemFee + paymentFee;
      if (payAmount < requiredMin) {
        return sendError(res, 'Payment amount is insufficient to cover ticket, service fee, and transaction cost', 400);
      }
    }

    const bookingData: any = {
      agency: agencyId,
      route: routeId,
      journeyType,
      origin,
      destination,
      travelDate: new Date(travelDate),
      travelTime,
      seats,
      seatNumbers,
      passengerDetails: passengerDetails?.length ? passengerDetails : [{ name: passengerName, phone: passengerPhone }],
      totalAmount,
      systemFee,
      agencyAmount,
      depositFee,
      payoutFee: (!isCash && payAmount > 0) ? quote.settlement.payout_fee : 0,
      netSystemFee,
      pricing: {
        ticketPrice: effectivePrice,
        seats,
        totalTicketValue: totalAmount,
        perTicketFee: serviceFeeFor(effectivePrice),
        multiPassengerRate: 1,
        bookingFee: systemFee,
        depositCost: depositFee,
        payoutCost: (!isCash && payAmount > 0) ? quote.settlement.payout_fee : 0,
        margin: netSystemFee,
        customerTotal: payAmount,
        transactionFee: paymentFee,
        discount,
        totalBeforeDiscount,
      },
      payoutAmount: (!isCash && payAmount > 0) ? payoutAmount : 0,
      payoutTo: (!isCash && payAmount > 0) ? payoutConfig.phone : undefined,
      payoutStatus: 'pending',
      referenceCode,
      paymentMethod: resolvedMethod,
      paymentProvider: resolvedProvider,
      paymentCountry: paymentCountryCode,
      paymentCurrency,
      paymentAmount,
      fxRate,
      paymentChannel,
      paymentFee,
      status: 'confirmed',
      isGuest: false,
      freeTicketUsed: payAmount === 0,
      isBulkBooking: isBulkBooking || false,
      purpose: purpose || undefined,
      pickupDistrict: pickupDistrict || undefined,
      pickupDescription: pickupDescription || undefined,
      contactPhone: contactPhone || undefined,
    };

    if (nationality) {
      bookingData.nationalityCode = nationality.code;
      bookingData.nationalityName = nationality.name;
    }
    if (destCountry) {
      bookingData.destinationCountryCode = destCountry.code;
      bookingData.destinationCountryName = destCountry.name;
    }

    bookingData.user = req.user.userId;
    if (req.user.email) bookingData.guestEmail = req.user.email;

    // Resolve any referral code before persisting, so promoter attribution is
    // frozen onto the booking at creation time and cannot be altered later.
    const attribution = await attributePromoter({
      customerId: req.user.userId as any,
      rawCode: req.body?.referralCode ?? req.body?.promoterCode,
    }).catch(() => ({}) as any);
    if (attribution?.promoter) {
      bookingData.promoter = attribution.promoter;
      bookingData.referral = attribution.referral;
      bookingData.referralCode = attribution.code;
    } else if (attribution?.rejectedReason) {
      // Keep the typed code for support/debugging, but do not attribute.
      bookingData.referralCode = attribution.code;
    }

    const booking = await Booking.create(bookingData);
    if (attribution?.referral) {
      // `firstBooking` is the referral's converting order, so only stamp it
      // once: a repeat order by the same customer must not overwrite it.
      await Referral.updateOne(
        { _id: attribution.referral, firstBooking: null },
        { $set: { firstBooking: booking._id } }
      ).catch(() => {});
    }

    let payment: any = null;
    if (isCash) {
      // Cash on arrival: booking is reserved, payment is collected at the station.
      booking.paymentStatus = 'pending';
      booking.payoutStatus = 'skipped';
      booking.paymentMethod = 'cash';
      await booking.save();
    } else if (payAmount > 0) {
      let result;
      try {
        result = await paymentService.initiateCollection({
          amount: paymentAmount,
          currency: paymentCurrency,
          phoneNumber: passengerPhone,
          method: resolvedMethod as any,
          provider: resolvedProvider,
          country: paymentCountryCode,
          fxRate,
          bookingId: booking._id.toString(),
        });
      } catch (initErr: any) {
        await Payment.deleteMany({ booking: booking._id }).catch(() => {});
        await Booking.findByIdAndDelete(booking._id).catch(() => {});
        throw initErr;
      }
      payment = result.payment;

      if (env.paymentEnv === 'development') {
        booking.paymentStatus = 'paid';
      } else {
        booking.paymentStatus = 'processing';
      }
      booking.paymentRef = payment._id?.toString();
      booking.transactionRef = payment.transactionId;
      booking.payoutStatus = 'pending_disbursement';
      await booking.save();
    } else {
      booking.paymentStatus = 'paid';
      booking.payoutStatus = 'skipped';
      await booking.save();
    }

    // A booking that is already paid has no verification step left to pass it
    // through, so this is the only chance to credit the promoter. Covers the
    // simulated-payment path (development env, free/redemption tickets); real
    // deposits are credited by DepositVerifyService once pawaPay confirms.
    if (booking.paymentStatus === 'paid') {
      await captureCommissionAndSettle({
        bookingId: booking._id,
        actorId: req.user?.userId,
        source: 'booking_created_paid',
      }).catch((err) => {
        console.error('Promoter commission capture failed:', err?.message || err);
      });
    }

    // Auto-generate the ticket immediately when payment is already confirmed
    // (free tickets / simulated dev env) or when the seat is reserved for cash
    // payment at the station. Real online payments stay "processing" here; the
    // ticket is issued in trackBooking after pawaPay verifies the collection.
    if (booking.paymentStatus === 'paid' || isCash) {
      try {
        await issueTicketForBooking(booking, payment);
      } catch (ticketErr) {
        console.error('Auto-ticket generation failed (non-fatal):', ticketErr);
      }
    }

    // `bookingData` always sets `status: 'confirmed'`, so the old
    // `status === 'confirmed'` branch was always taken and `new_booking` was
    // dead code. Agents therefore never received the live new-booking alert
    // (and, because only `new_booking` is mirrored to FCM, no push either).
    // Status changes keep their own `booking_confirmed` / `booking_status`
    // events, so creation always broadcasts `new_booking`.
    emitToAgency(agencyId, 'new_booking', {
      booking: booking.toObject(),
      // Flat copies of the identifiers keep the socket payload and the FCM
      // push identical, so a foreground app does not show the same alert
      // twice (the dedupe key is type + entity id) and the notification can
      // deep-link straight to the booking.
      bookingId: booking._id,
      referenceCode,
      origin,
      destination,
      message: isCash
        ? `New pay-on-arrival booking ${referenceCode} - ${payAmount} RWF. Confirm payment when the passenger arrives.`
        : `New booking ${referenceCode} - ${totalAmount} RWF`,
    });

    // The agent is only alerted once the booking is PAID — an unpaid booking is
    // not actionable. notifyAgentsBookingPaid covers the already-paid path below
    // and every later payment-confirmation path (webhook, poller, admin).
    if (booking.paymentStatus === 'paid') {
      await notifyAgentsBookingPaid(booking);
    }

    // Find agency admin first (needed for notification logic)
    let agencyAdminUser: any = null;
    try {
      agencyAdminUser = await User.findOne({ agency: agencyId, role: 'agency_admin' });
    } catch (e) { /* ignore */ }

    // Notify booking user (skip if the user IS the agency admin - they get the agency notification instead)
    if (req.user && !(req.user.role === 'agency_admin' && req.user.userId?.toString() === agencyAdminUser?._id?.toString())) {
      await Notification.create({
        user: req.user.userId,
        booking: booking._id,
        type: booking.status === 'confirmed' ? 'booking_confirmed' : 'booking_created',
        title: booking.status === 'confirmed' ? 'Booking Confirmed' : 'Booking Created',
        message: booking.status === 'confirmed'
          ? `Your booking ${referenceCode} has been confirmed. Total: ${isCash ? payAmount : totalAmount} RWF${isCash ? ' - pay in cash at the bus station' : ''}`
          : `Your booking ${referenceCode} has been created. Total: ${isCash ? payAmount : totalAmount} RWF`,
      });
    }

    // Notify agency admin
    if (agencyAdminUser) {
      const passengerName = booking.passengerDetails?.[0]?.name || (req.user ? 'Customer' : 'Guest');
      await Notification.create({
        user: agencyAdminUser._id,
        booking: booking._id,
        type: 'booking_created',
        title: 'New Booking Received',
        message: `New booking ${referenceCode} from ${passengerName}. Route: ${origin} → ${destination}. Total: ${totalAmount} RWF`,
      });
    }

    // Notify system admin
    try {
      const systemAdmins = await User.find({ role: 'system_admin' }).select('_id');
      const passengerName = booking.passengerDetails?.[0]?.name || (req.user ? 'Customer' : 'Guest');
      for (const admin of systemAdmins) {
        await Notification.create({
          user: admin._id,
          booking: booking._id,
          type: 'booking_created',
          title: 'New Platform Booking',
          message: `New booking ${referenceCode} (${passengerName}) on ${agency.name}. Route: ${origin} → ${destination}. Total: ${totalAmount} RWF`,
        });
      }
    } catch (notifErr) {
      console.warn('System admin notification failed:', notifErr);
    }

    // Reload booking with populated fields for the response
    const populatedBooking = await Booking.findById(booking._id)
      .populate('agency', 'name logo')
      .populate('route', 'origin destination price');

    return sendSuccess(res, {
      booking: populatedBooking || booking,
      paymentStatus: booking.paymentStatus,
      paymentRef: (payment as any)?.depositId,
      paymentChannel,
      paymentFee,
    }, 'Booking created successfully', 201);
  } catch (error: any) {
    return sendError(res, error.message || 'Booking creation failed', 500);
  }
}

export async function createGuestBooking(req: AuthRequest, res: Response) {
  try {
    const {
      routeId, agencyId, origin, pickupPoint, destination,
      travelDate, travelTime, seats, passengerDetails,
      paymentMethod, phone,
      guestName, contactPhone,
      paymentProvider, paymentCountry,
    } = req.body;

    const requestedChannel = String(req.body.paymentChannel || 'pawapay_online');
    const paymentChannel: 'pawapay_online' | 'cash_at_station' =
      requestedChannel === 'cash_at_station' ? 'cash_at_station' : 'pawapay_online';
    const isCash = paymentChannel === 'cash_at_station';
    const journeyType = 'east_africa' as const;

    if (!routeId || !agencyId || !origin || !destination || !travelDate || !travelTime || !seats || !phone) {
      return sendError(res, 'Missing required booking fields');
    }
    if (!isCash && !paymentMethod) {
      return sendError(res, 'Missing required booking fields');
    }
    if (!guestName) {
      return sendError(res, 'Guest name is required for guest booking');
    }

    // Resolve the selected country/provider against pawaPay's active options.
    // Old clients that do not send a country keep the Rwandan defaults.
    const requestedCountry = normalizeCountryCode(paymentCountry) || 'RWA';
    let providerSelection = !isCash && paymentProvider
      ? await findProviderOption(requestedCountry, paymentProvider)
      : null;
    if (!isCash && paymentProvider && !providerSelection) {
      return sendError(
        res,
        'That payment option is not available in the selected country. Please pick another one.',
        400,
      );
    }

    // Same phone-prefix guard as the registered flow: never charge an Airtel
    // number through MTN (or vice versa) because a client defaulted to it.
    const detectedNetwork = !isCash
      ? detectPaymentNetwork(String(phone || ''), providerSelection?.country.code || requestedCountry)
      : null;
    if (detectedNetwork) {
      const detectedMethod = paymentMethodForNetwork(detectedNetwork);
      const currentMethod = String(providerSelection?.provider.method || paymentMethod || '').toLowerCase();
      const canUseDetected =
        !providerSelection || currentMethod === 'mom' || currentMethod === 'airtel';
      if (canUseDetected && (!providerSelection || currentMethod !== detectedMethod)) {
        const matchingProvider = await findProviderByMethod(
          providerSelection?.country.code || requestedCountry,
          detectedMethod,
        );
        if (matchingProvider) providerSelection = matchingProvider;
      }
    }

    const paymentCountryCode = providerSelection?.country.code || requestedCountry;
    const paymentCurrency = providerSelection?.provider.currency || 'RWF';
    const phonePrefix = providerSelection?.country.prefix || dialPrefixForCountry(requestedCountry) || '250';
    const resolvedProvider = isCash ? undefined : providerSelection?.provider.provider;
    const resolvedMethod = isCash
      ? 'cash'
      : (providerSelection?.provider.method
        || (detectedNetwork ? paymentMethodForNetwork(detectedNetwork) : paymentMethod));

    const route = await Route.findById(routeId);
    if (!route) return sendError(res, 'Route not found', 404);

    const agency = await Agency.findById(agencyId);
    if (!agency) return sendError(res, 'Agency not found', 404);

    // Verify route is active
    if (route.status !== 'active') {
      return sendError(res, 'This route is no longer available', 400);
    }

    // Verify departure time exists for this route
    if (route.departureTimes && route.departureTimes.length > 0) {
      if (!route.departureTimes.includes(travelTime)) {
        return sendError(res, 'Selected departure time is not available for this route', 400);
      }
    }

    // Verify the agency matches the route
    if (route.agency.toString() !== agencyId) {
      return sendError(res, 'Agency does not match this route', 400);
    }

    const checkDate = new Date(travelDate);
    checkDate.setHours(0, 0, 0, 0);
    const isBlocked = await DepartureBlock.findOne({
      agency: agencyId,
      route: routeId,
      travelDate: checkDate,
      travelTime,
    });
    if (isBlocked) {
      return sendError(res, 'Bookings for this departure have been closed. Please choose another available departure time.', 400);
    }

    // Same-day travel is allowed while a departure remains; past dates aren't.
    const dateTimeError = validateBookableDateTime(travelDate, travelTime);
    if (dateTimeError) {
      return sendError(res, dateTimeError, 400);
    }

    const cleanPhone = normalizePhoneForCountry(phone, phonePrefix);

    let user = await User.findOne({ phone: cleanPhone });
    let isNewUser = false;

    if (!user) {
      isNewUser = true;
      const baseUsername = `guest_${cleanPhone.replace(/\D/g, '')}`;
      let username = baseUsername;
      let counter = 1;
      while (await User.findOne({ username })) {
        username = `${baseUsername}${counter}`;
        counter++;
      }

      const randomPassword = crypto.randomBytes(16).toString('hex');
      const hashedPassword = await bcrypt.hash(randomPassword, 12);

      user = await User.create({
        username: username.toLowerCase(),
        password: hashedPassword,
        name: guestName,
        phone: cleanPhone,
        role: 'user',
        language: 'en',
      });
    }

    const seatNumbers = req.body.seatNumbers?.length ? req.body.seatNumbers : Array.from({ length: seats }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 4))}${(i % 4) + 1}`);

    // Backend determines the ticket price — never trust the frontend
    const effectivePrice = getEffectiveTicketPrice(route, destination);
    const totalAmount = effectivePrice * seats;
    const referenceCode = await resolveBookingReference(req.body?.referenceCode);
    const nationalityInput = String(
      req.body?.nationalityCode || req.body?.nationality || '',
    ).trim();
    const nationality = nationalityInput ? nationalityByCode(nationalityInput) : undefined;
    if (nationalityInput && !nationality) {
      return sendError(res, 'Please choose a valid nationality', 400);
    }
    const destCountry = resolveDestinationCountry(route.countries, destination);

    // Group discount: 5% off total for > 2 tickets, only when tx costs + income stay safe.
    const quote = ticketQuote({
      ticketPrice: totalAmount,
      depositMno: isCash ? 'MTN' : mnoFromPaymentMethod(resolvedMethod),
      payoutMno: 'MTN',
      seats,
    });
    let systemFee = quote.service_fee;
    let agencyAmount = totalAmount;
    let payAmount = quote.total_price;
    let paymentFee = quote.processing_fee;

    let totalBeforeDiscount = quote.total_before_discount;
    if (isCash) {
      // Cash is collected at the bus station: the online quote plus a 1,000 RWF
      // reservation-risk fee. There are no online transaction costs, so the
      // amount above the ticket fare is recorded as system fee.
      payAmount = quote.total_price + CASH_RESERVATION_FEE;
      systemFee = payAmount - totalAmount;
      agencyAmount = totalAmount;
      paymentFee = 0;
      totalBeforeDiscount = quote.total_before_discount + CASH_RESERVATION_FEE;
    }

    // The traveller is charged in their own currency; RWF remains the ledger
    // currency for the ticket, fees and settlements.
    const paymentAmount = convertFromRwf(payAmount, paymentCurrency);
    const fxRate = rwfPerUnit(paymentCurrency);

    const providerMin = providerSelection?.provider.minAmount;
    const providerMax = providerSelection?.provider.maxAmount;
    if (!isCash && paymentAmount > 0 && providerMin != null && paymentAmount < providerMin) {
      return sendError(
        res,
        `The minimum amount for ${providerSelection!.provider.name} is ${providerMin} ${paymentCurrency}. Please choose another payment option.`,
        400,
      );
    }
    if (!isCash && paymentAmount > 0 && providerMax != null && paymentAmount > providerMax) {
      return sendError(
        res,
        `The maximum amount for ${providerSelection!.provider.name} is ${providerMax} ${paymentCurrency}. Please choose another payment option.`,
        400,
      );
    }

    const payoutConfig = await getPayoutConfig();
    const depositFee = (!isCash && payAmount > 0) ? quote.settlement.deposit_fee : 0;
    const payoutAmount = agencyAmount;
    const netSystemFee = payAmount > 0
      ? (isCash ? round2(systemFee) : round2(quote.settlement.service_fee_kept))
      : 0;

    // Backend validation: customerTotal must cover ticket + Katisha fee + transaction fee
    if (!isCash && payAmount > 0) {
      const requiredMin = totalAmount + systemFee + paymentFee;
      if (payAmount < requiredMin) {
        return sendError(res, 'Payment amount is insufficient to cover ticket, service fee, and transaction cost', 400);
      }
    }

    const bookingData: any = {
      agency: agencyId,
      route: routeId,
      journeyType,
      origin,
      destination,
      travelDate: new Date(travelDate),
      travelTime,
      seats,
      seatNumbers,
      passengerDetails: passengerDetails?.length ? passengerDetails : [{ name: guestName, phone: cleanPhone }],
      totalAmount,
      systemFee,
      agencyAmount,
      depositFee,
      payoutFee: isCash ? 0 : quote.settlement.payout_fee,
      netSystemFee,
      pricing: {
        ticketPrice: effectivePrice,
        seats,
        totalTicketValue: totalAmount,
        perTicketFee: serviceFeeFor(effectivePrice),
        multiPassengerRate: 1,
        bookingFee: systemFee,
        depositCost: depositFee,
        payoutCost: isCash ? 0 : quote.settlement.payout_fee,
        margin: netSystemFee,
        customerTotal: payAmount,
        transactionFee: paymentFee,
        discount: quote.discount,
        totalBeforeDiscount,
      },
      payoutAmount: isCash ? 0 : payoutAmount,
      payoutTo: isCash ? undefined : payoutConfig.phone,
      payoutStatus: 'pending',
      referenceCode,
      paymentMethod: resolvedMethod,
      paymentProvider: resolvedProvider,
      paymentCountry: paymentCountryCode,
      paymentCurrency,
      paymentAmount,
      fxRate,
      paymentChannel,
      paymentFee,
      status: 'confirmed',
      isGuest: true,
      guestPhone: cleanPhone,
      guestName,
      contactPhone: contactPhone || undefined,
      freeTicketUsed: false,
      isBulkBooking: false,
      user: user._id,
    };

    if (nationality) {
      bookingData.nationalityCode = nationality.code;
      bookingData.nationalityName = nationality.name;
    }
    if (destCountry) {
      bookingData.destinationCountryCode = destCountry.code;
      bookingData.destinationCountryName = destCountry.name;
    }

    // Same attribution as the signed-in path: a promoter link should earn
    // commission whether the customer books as a guest or with an account.
    const attribution = await attributePromoter({
      customerId: user._id as any,
      rawCode: req.body?.referralCode ?? req.body?.promoterCode,
    }).catch(() => ({}) as any);
    if (attribution?.promoter) {
      bookingData.promoter = attribution.promoter;
      bookingData.referral = attribution.referral;
      bookingData.referralCode = attribution.code;
    } else if (attribution?.rejectedReason) {
      bookingData.referralCode = attribution.code;
    }

    const booking = await Booking.create(bookingData);
    if (attribution?.referral) {
      // `firstBooking` is the referral's converting order, so only stamp it
      // once: a repeat order by the same customer must not overwrite it.
      await Referral.updateOne(
        { _id: attribution.referral, firstBooking: null },
        { $set: { firstBooking: booking._id } }
      ).catch(() => {});
    }

    let payment: any = null;
    if (isCash) {
      // Cash on arrival: booking is reserved, payment is collected at the station.
      booking.paymentStatus = 'pending';
      booking.payoutStatus = 'skipped';
      booking.paymentMethod = 'cash';
      await booking.save();
    } else if (payAmount > 0) {
      let result;
      try {
        result = await paymentService.initiateCollection({
          amount: paymentAmount,
          currency: paymentCurrency,
          phoneNumber: cleanPhone,
          method: resolvedMethod as any,
          provider: resolvedProvider,
          country: paymentCountryCode,
          fxRate,
          bookingId: booking._id.toString(),
        });
      } catch (initErr: any) {
        await Payment.deleteMany({ booking: booking._id }).catch(() => {});
        await Booking.findByIdAndDelete(booking._id).catch(() => {});
        throw initErr;
      }
      payment = result.payment;

      if (env.paymentEnv === 'development') {
        booking.paymentStatus = 'paid';
      } else {
        booking.paymentStatus = 'processing';
      }
      booking.paymentRef = payment._id?.toString();
      booking.transactionRef = payment.transactionId;
      booking.payoutStatus = 'pending_disbursement';
      await booking.save();
    } else {
      booking.paymentStatus = 'paid';
      booking.payoutStatus = 'skipped';
      await booking.save();
    }

    // A booking that is already paid has no verification step left to pass it
    // through, so this is the only chance to credit the promoter. Covers the
    // simulated-payment path (development env, free/redemption tickets); real
    // deposits are credited by DepositVerifyService once pawaPay confirms.
    if (booking.paymentStatus === 'paid') {
      await captureCommissionAndSettle({
        bookingId: booking._id,
        actorId: req.user?.userId,
        source: 'booking_created_paid',
      }).catch((err) => {
        console.error('Promoter commission capture failed:', err?.message || err);
      });
    }

    // Auto-generate the ticket when payment is already confirmed (simulated dev
    // env) or when the seat is reserved for cash payment at the station. Real
    // online payments stay "processing" here; the ticket is issued in
    // trackBooking after pawaPay verifies the collection as COMPLETED.
    if (booking.paymentStatus === 'paid' || isCash) {
      try {
        await issueTicketForBooking(booking, payment);
      } catch (ticketErr) {
        console.error('Auto-ticket generation failed (non-fatal):', ticketErr);
      }
    }

    // `bookingData` always sets `status: 'confirmed'`, so the old
    // `status === 'confirmed'` branch was always taken and `new_booking` was
    // dead code. Agents therefore never received the live new-booking alert
    // (and, because only `new_booking` is mirrored to FCM, no push either).
    // Status changes keep their own `booking_confirmed` / `booking_status`
    // events, so creation always broadcasts `new_booking`.
    emitToAgency(agencyId, 'new_booking', {
      booking: booking.toObject(),
      // Flat copies of the identifiers keep the socket payload and the FCM
      // push identical, so a foreground app does not show the same alert
      // twice (the dedupe key is type + entity id) and the notification can
      // deep-link straight to the booking.
      bookingId: booking._id,
      referenceCode,
      origin,
      destination,
      message: isCash
        ? `New pay-on-arrival booking ${referenceCode} - ${payAmount} RWF. Confirm payment when the passenger arrives.`
        : `New booking ${referenceCode} - ${totalAmount} RWF`,
    });

    // The agent is only alerted once the booking is PAID — an unpaid booking is
    // not actionable. notifyAgentsBookingPaid covers the already-paid path below
    // and every later payment-confirmation path (webhook, poller, admin).
    if (booking.paymentStatus === 'paid') {
      await notifyAgentsBookingPaid(booking);
    }

    // Generate auth tokens so the guest is auto-logged in
    const tokenPayload = { userId: user._id.toString(), role: user.role, email: user.email || '' };
    const accessToken = generateAccessToken(tokenPayload);
    const refreshTokenVal = generateRefreshToken(tokenPayload);

    user.refreshToken = refreshTokenVal;
    await user.save();

    // Notify the guest user about their created booking (so the in-app
    // Notifications tab is populated for guest accounts too).
    try {
      await Notification.create({
        user: user._id,
        booking: booking._id,
        type: 'booking_created',
        title: 'Booking Created',
        message: `Your booking ${referenceCode} has been created. Route: ${origin} → ${destination}. Total: ${payAmount} RWF`,
      });
    } catch (notifErr) {
      console.warn('Guest booking notification failed:', notifErr);
    }

    // Notify agency admin
    let agencyAdminUser: any = null;
    try {
      agencyAdminUser = await User.findOne({ agency: agencyId, role: 'agency_admin' });
    } catch (e) { /* ignore */ }

    if (agencyAdminUser) {
      await Notification.create({
        user: agencyAdminUser._id,
        booking: booking._id,
        type: 'booking_created',
        title: 'New Booking Received',
        message: `New booking ${referenceCode} from ${guestName}. Route: ${origin} → ${destination}. Total: ${totalAmount} RWF`,
      });
    }

    try {
      const systemAdmins = await User.find({ role: 'system_admin' }).select('_id');
      for (const admin of systemAdmins) {
        await Notification.create({
          user: admin._id,
          booking: booking._id,
          type: 'booking_created',
          title: 'New Platform Booking',
          message: `New booking ${referenceCode} (${guestName}) on ${agency.name}. Route: ${origin} → ${destination}. Total: ${totalAmount} RWF`,
        });
      }
    } catch (notifErr) {
      console.warn('System admin notification failed:', notifErr);
    }

    const populatedBooking = await Booking.findById(booking._id)
      .populate('agency', 'name logo')
      .populate('route', 'origin destination price');

    return sendSuccess(res, {
      booking: populatedBooking || booking,
      paymentStatus: booking.paymentStatus,
      paymentRef: (payment as any)?.depositId,
      paymentChannel,
      paymentFee,
      user: { id: user._id, username: user.username, name: user.name, phone: user.phone, role: user.role, language: user.language },
      accessToken,
      refreshToken: refreshTokenVal,
    }, 'Booking created successfully', 201);
  } catch (error: any) {
    return sendError(res, error.message || 'Guest booking failed', 500);
  }
}

export async function getUserBookings(req: AuthRequest, res: Response) {
  try {
    const filter: any = {};
    
    if (req.user) {
      const conditions: any[] = [{ user: req.user.userId }];
      if (req.user.email) {
        conditions.push({ guestEmail: req.user.email });
      }
      filter.$or = conditions;
    } else if (req.query.email) {
      filter.guestEmail = req.query.email;
    } else if (req.query.phone) {
      filter.guestPhone = req.query.phone;
    }

    if (req.query.status) {
      filter.status = req.query.status;
    } else {
      // A booking is only "placed" once its payment is confirmed. Processing or
      // failed online payments must NOT appear in the user's trips — a ticket is
      // only issued after pawaPay verifies the deposit as COMPLETED. Two
      // exceptions: MoMo merchant-code payments stay "processing" until an admin
      // reviews them, and confirmed cash-at-station reservations stay "pending"
      // until the passenger pays at the station. Both must remain visible in My
      // Trips with their ticket/receipt.
      filter.$and = [
        {
          $or: [
            { paymentStatus: 'paid' },
            { paymentStatus: 'processing', status: { $nin: ['cancelled', 'rejected'] } },
            { paymentChannel: 'cash_at_station', paymentStatus: 'pending', status: 'confirmed' },
          ],
        },
      ];
    }
    if (req.query.referenceCode) filter.referenceCode = req.query.referenceCode;

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
    const skip = (page - 1) * limit;

    const total = await Booking.countDocuments(filter);
    const bookings = await Booking.find(filter)
      .populate('user', 'name email phone')
      .populate('agency', 'name logo')
      .populate('route', 'origin destination price')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    return sendSuccess(res, { bookings, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgencyBookings(req: AuthRequest, res: Response) {
  try {
    if (!req.user?.agency) return sendError(res, 'No agency assigned', 400);

    const filter: any = { agency: req.user.agency };
    if (req.query.status) filter.status = req.query.status;

    if (req.query.startDate && req.query.endDate) {
      filter.travelDate = {
        $gte: new Date(req.query.startDate as string),
        $lte: new Date(req.query.endDate as string),
      };
    } else if (req.query.date) {
      const date = new Date(req.query.date as string);
      filter.travelDate = { $gte: date, $lte: new Date(date.getTime() + 86400000) };
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const total = await Booking.countDocuments(filter);
    const bookings = await Booking.find(filter)
      .populate('user', 'name email phone')
      .populate('route', 'origin destination price via')
      .populate('handledBy', 'name username')
      .populate('confirmedBy', 'name username')
      .populate('rejectedBy', 'name username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    return sendSuccess(res, { bookings, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getBooking(req: AuthRequest, res: Response) {
  try {
    const booking = await Booking.findById(req.params.id)
      .populate('agency', 'name logo phone email')
      .populate('route', 'origin destination via price')
      .populate('user', 'name email phone')
      .populate('confirmedBy', 'name');

    if (!booking) return sendError(res, 'Booking not found', 404);

    if (req.user?.role === 'user' || req.user?.role === 'regular_user') {
      const isOwner = booking.user?.toString() === req.user.userId;
      // Guest accounts are identified by phone (they have no email), so match
      // the booking's guest phone against the authenticated user's phone (or
      // email as a fallback) when the ownership id doesn't line up.
      const isGuestMatch = booking.isGuest && booking.guestPhone && (
        booking.guestPhone === req.user.phone || booking.guestPhone === req.user.email
      );
      if (!isOwner && !isGuestMatch) {
        return sendError(res, 'Access denied', 403);
      }
    }
    
    const ticket = await Ticket.findOne({ booking: booking._id });

    return sendSuccess(res, { booking, ticket });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function trackBooking(req: AuthRequest, res: Response) {
  try {
    const { referenceCode } = req.params;
    
    const booking = await Booking.findOne({ referenceCode })
      .populate('agency', 'name logo')
      .populate('route', 'origin destination via price');

    if (!booking) return sendError(res, 'Booking not found', 404);

    // Verify the pawaPay collection: a booking only becomes paid when pawaPay
    // reports the deposit as COMPLETED. The ticket is issued here, never at
    // booking creation for a real payment.
    // Merchant code payments are not verified through pawaPay — they require
    // manual/admin confirmation, so skip this block entirely.
    if (booking.paymentStatus === 'processing' && env.paymentEnv !== 'development') {
      const payment = await Payment.findOne({ booking: booking._id, depositId: { $exists: true, $ne: '' } });
      if (payment?.depositId) {
        try {
          const { status } = await paymentService.verifyCollection(payment.depositId);
          if (status === 'COMPLETED') {
            booking.paymentStatus = 'paid';
            payment.status = 'paid';
            payment.transactionId = payment.transactionId || `PAY-${Date.now()}`;
            await Promise.all([booking.save(), payment.save()]);

            const existingTicket = await Ticket.findOne({ booking: booking._id });
            if (!existingTicket) {
              await issueTicketForBooking(booking, payment);
            }

            await notifyAgentsBookingPaid(booking);

            if (booking.user) {
              emitPaymentStatus(booking.user.toString(), {
                bookingId: booking._id.toString(),
                referenceCode: booking.referenceCode,
                status: 'confirmed',
              });
              await Notification.create({
                user: booking.user,
                booking: booking._id,
                type: 'booking_confirmed',
                title: 'Payment Confirmed',
                message: `Your payment for booking ${booking.referenceCode} was received. Your ticket is now ready.`,
              }).catch((notifErr: any) => console.warn('Payment confirmation notification failed:', notifErr));
            }
          } else if (['FAILED', 'REJECTED', 'EXPIRED', 'NOT_FOUND'].includes(status)) {
            booking.paymentStatus = 'failed';
            payment.status = 'failed';
            booking.status = 'cancelled';
            await Promise.all([booking.save(), payment.save()]);

            if (booking.user) {
              emitPaymentStatus(booking.user.toString(), {
                bookingId: booking._id.toString(),
                referenceCode: booking.referenceCode,
                status: 'failed',
              });
            }
          }
        } catch (verifyErr: any) {
          console.warn(`[Payment] Deposit verification failed for ${booking.referenceCode}:`, verifyErr?.message || verifyErr);
        }
      }
    }

    const ticket = await Ticket.findOne({ booking: booking._id });

    // Return limited PII for public endpoint - no passenger names, phones, or emails
    return sendSuccess(res, {
      booking: {
        referenceCode: booking.referenceCode,
        origin: booking.origin,
        destination: booking.destination,
        travelDate: booking.travelDate,
        travelTime: booking.travelTime,
        seats: booking.seats,
        status: booking.status,
        paymentStatus: booking.paymentStatus,
        agency: booking.agency,
        route: booking.route,
      },
      ticket: ticket ? {
        imageUrl: ticket.imageUrl,
        hash: ticket.hash,
      } : null,
    });
  } catch (error: any) {
    return sendError(res, 'Unable to track booking', 500);
  }
}

/**
 * Lightweight payment-status-only endpoint for rapid polling.
 * Returns just `{ paymentStatus, status }` — no populated fields, no ticket
 * lookup. Still actively verifies with pawaPay when the booking is
 * 'processing' so the caller always gets the latest status.
 */
export async function trackBookingStatus(req: AuthRequest, res: Response) {
  try {
    const { referenceCode } = req.params;

    const booking = await Booking.findOne({ referenceCode })
      .select('paymentStatus status paymentChannel paymentRef');

    if (!booking) return sendError(res, 'Booking not found', 404);

    // Verify with pawaPay if still processing (same logic as trackBooking)
    if (booking.paymentStatus === 'processing' && env.paymentEnv !== 'development') {
      const payment = await Payment.findOne({ booking: booking._id, depositId: { $exists: true, $ne: '' } })
        .select('depositId');
      if (payment?.depositId) {
        try {
          const { status } = await paymentService.verifyCollection(payment.depositId);
          if (status === 'COMPLETED') {
            booking.paymentStatus = 'paid';
            await booking.save();
            Payment.updateOne(
              { booking: booking._id },
              { $set: { status: 'paid', transactionId: `PAY-${Date.now()}` } },
            ).catch(() => {});

            const existingTicket = await Ticket.findOne({ booking: booking._id });
            if (!existingTicket) {
              const fullBooking = await Booking.findById(booking._id);
              if (fullBooking) {
                const fullPayment = await Payment.findOne({ booking: booking._id });
                if (fullPayment) {
                  try { await issueTicketForBooking(fullBooking, fullPayment); } catch {}
                }
              }
            }

            await notifyAgentsBookingPaid(booking);

            if (booking.user) {
              emitPaymentStatus(booking.user.toString(), {
                bookingId: booking._id.toString(),
                referenceCode: booking.referenceCode,
                status: 'confirmed',
              });
            }
          } else if (['FAILED', 'REJECTED', 'EXPIRED', 'NOT_FOUND'].includes(status)) {
            booking.paymentStatus = 'failed';
            booking.status = 'cancelled';
            await booking.save();
            Payment.updateOne(
              { booking: booking._id },
              { $set: { status: 'failed' } },
            ).catch(() => {});

            if (booking.user) {
              emitPaymentStatus(booking.user.toString(), {
                bookingId: booking._id.toString(),
                referenceCode: booking.referenceCode,
                status: 'failed',
              });
            }
          }
        } catch {
          // pawaPay temporarily unreachable — return current DB status
        }
      }
    }

    return sendSuccess(res, {
      paymentStatus: booking.paymentStatus,
      status: booking.status,
    });
  } catch (error: any) {
    return sendError(res, 'Unable to check payment status', 500);
  }
}

export async function confirmBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id);
    
    if (!booking) return sendError(res, 'Booking not found', 404);
    if (booking.status !== 'pending') return sendError(res, 'Booking is not in pending status');

    booking.status = 'confirmed';
    booking.confirmedBy = req.user!.userId as any;
    booking.confirmedAt = new Date();
    await booking.save();

    // Free ticket reward system — 1 free ticket per N paid bookings
    if (booking.user && !booking.freeTicketUsed) {
      const user = await User.findById(booking.user);
      if (user) {
        const enabledSetting = await SystemSetting.findOne({ key: 'free_ticket_enabled' });
        const thresholdSetting = await SystemSetting.findOne({ key: 'free_ticket_threshold' });
        const enabled = enabledSetting ? enabledSetting.value !== false : true;
        const threshold = (thresholdSetting?.value as number) || 20;

        if (enabled) {
          user.bookingCount = (user.bookingCount || 0) + 1;
          if (user.bookingCount >= threshold) {
            user.freeTickets = (user.freeTickets || 0) + 1;
            user.bookingCount = 0;
          }
        }
        await user.save();
      }
    }

    emitToAgency(booking.agency.toString(), 'booking_confirmed', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
    });

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'confirmed',
      });
      await Notification.create({
        user: booking.user,
        booking: booking._id,
        type: 'booking_confirmed',
        title: 'Booking Confirmed',
        message: `Your booking ${booking.referenceCode} has been confirmed.`,
      });
    }

    return sendSuccess(res, { booking }, 'Booking confirmed');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function issueBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id);

    if (!booking) return sendError(res, 'Booking not found', 404);
    if (booking.status !== 'confirmed') return sendError(res, 'Booking is not in confirmed status');

    booking.status = 'issued';
    booking.issuedBy = req.user!.userId as any;
    booking.issuedAt = new Date();
    booking.readyAt = new Date();
    booking.readyBy = req.user!.userId as any;
    if (!booking.agentSeen) {
      booking.agentSeen = true;
      booking.agentSeenAt = new Date();
      booking.agentSeenBy = req.user!.userId as any;
    }
    await booking.save();

    await ensureBookingReceipt(booking);

    emitToAgency(booking.agency.toString(), 'booking_issued', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
    });

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'issued',
      });
      await Notification.create({
        user: booking.user,
        booking: booking._id,
        type: 'booking_issued',
        title: 'Ticket Issued',
        message: `Your ticket ${booking.referenceCode} has been issued and is ready.`,
      });
    }

    return sendSuccess(res, { booking }, 'Ticket issued');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Atomically attributes an unclaimed booking to [agentId].
 *
 * Two agents can tap "Confirm" before either request finishes; a plain
 * read-then-save would let both believe they own the booking. The conditional
 * update makes the database pick exactly one winner. Returns the updated
 * booking, or null when another agent claimed it first.
 */
async function claimBookingForAgent(bookingId: any, agentId: any) {
  return Booking.findOneAndUpdate(
    {
      _id: bookingId,
      $or: [
        { agentSeen: { $ne: true } },
        { agentSeenBy: { $exists: false } },
        { agentSeenBy: null },
      ],
    },
    {
      $set: {
        agentSeen: true,
        agentSeenAt: new Date(),
        agentSeenBy: agentId,
      },
    },
    { new: true },
  );
}

/**
 * Agent acknowledges they have seen a paid, confirmed booking. This does not
 * issue the ticket: the booking stays "confirmed" until the agent has printed /
 * collected the physical ticket, photographed it and marked it ready.
 */
export async function markBookingSeen(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id).populate('route', 'origin destination');

    if (!booking) return sendError(res, 'Booking not found', 404);
    const isCashAtStation =
      booking.paymentChannel === 'cash_at_station' ||
      booking.paymentMethod === 'cash';
    const isCashPending =
      isCashAtStation &&
      booking.paymentStatus === 'pending' &&
      booking.status === 'confirmed';
    if (booking.paymentStatus !== 'paid' && !isCashPending) {
      return sendError(res, 'This booking has not been paid yet', 400);
    }
    if (booking.status === 'pending') {
      return sendError(res, 'This booking has not been confirmed yet', 400);
    }
    if (booking.status === 'cancelled' || booking.status === 'rejected') {
      return sendError(res, 'This booking is no longer active', 400);
    }

    const actorId = req.user!.userId as any;
    const claimedByAnotherAgent =
      booking.agentSeen &&
      booking.agentSeenBy != null &&
      String(booking.agentSeenBy) !== String(actorId);

    // A confirmed booking belongs to the agent who confirmed it: that agent
    // uploads the physical-ticket photo. Other agents must not take it over.
    // Agency admins may still act from the dashboard, so only block agents.
    // `roles` is the authoritative list (an account can hold several roles).
    if (claimedByAnotherAgent && req.user!.roles?.includes('agent')) {
      return sendError(
        res,
        'Another agent has already confirmed this booking',
        409,
      );
    }

    if (!booking.agentSeen || !booking.agentSeenBy) {
      const claimed = await claimBookingForAgent(booking._id, actorId);
      if (!claimed) {
        // Lost the race: another agent's confirmation landed first.
        return sendError(
          res,
          'Another agent has already confirmed this booking',
          409,
        );
      }
      booking.agentSeen = claimed.agentSeen;
      booking.agentSeenAt = claimed.agentSeenAt;
      booking.agentSeenBy = claimed.agentSeenBy;
    }

    // Cash collected at the station: the agent's confirmation marks the
    // pay-on-arrival balance as paid, then the same ticket-photo step follows.
    if (isCashPending) {
      booking.paymentStatus = 'paid';
      booking.paidAt = new Date();
      await booking.save();
    }

    const seenPayload = {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
      agentSeenAt: booking.agentSeenAt,
    };
    emitToAgency(booking.agency.toString(), 'booking_seen', seenPayload);
    // Independent agents can see this booking too but are not in the agency
    // room; tell them so the now-claimed booking drops out of their feed.
    await emitToIndependentAgents(
      booking.agency,
      'booking_seen',
      seenPayload,
      actorId,
    );

    // Let the agency admin know the agent has picked up the booking.
    try {
      const admins = await User.find({ agency: booking.agency, role: 'agency_admin' }).select('_id');
      for (const admin of admins) {
        await Notification.create({
          user: admin._id,
          booking: booking._id,
          type: 'booking_seen',
          title: 'Booking Seen by Agent',
          message: `Booking ${booking.referenceCode} has been seen by an agent. Route: ${booking.origin} → ${booking.destination}.`,
        });
      }
    } catch (notifyErr) {
      console.warn('Agency admin seen notification failed:', notifyErr);
    }

    return sendSuccess(
      res,
      { booking },
      isCashPending ? 'Cash payment confirmed' : 'Booking marked as seen',
    );
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Agent has issued the physical ticket and photographed it. The photo is
 * mandatory proof: the passenger is notified only after it is stored.
 */
export async function markBookingReady(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!req.file) {
      return sendError(res, 'A photo of the issued ticket is required', 400);
    }

    const booking = await Booking.findById(id);
    if (!booking) return sendError(res, 'Booking not found', 404);
    if (booking.paymentStatus !== 'paid') {
      return sendError(res, 'This booking has not been paid yet', 400);
    }
    if (booking.status !== 'confirmed' && booking.status !== 'issued') {
      return sendError(res, 'This booking is not ready to be issued', 400);
    }

    // Only the agent who confirmed the booking may upload its physical-ticket
    // photo. Agency admins keep an override for dashboard use.
    if (
      req.user!.roles?.includes('agent') &&
      booking.agentSeen &&
      booking.agentSeenBy != null &&
      String(booking.agentSeenBy) !== String(req.user!.userId)
    ) {
      return sendError(
        res,
        'This booking was confirmed by another agent',
        403,
      );
    }

    // Uploading straight away (without tapping "Confirm" first) also claims
    // the booking, atomically, so a concurrent agent cannot take it over.
    if (!booking.agentSeen || !booking.agentSeenBy) {
      const claimed = await claimBookingForAgent(booking._id, req.user!.userId);
      if (!claimed && req.user!.roles?.includes('agent')) {
        return sendError(
          res,
          'This booking was confirmed by another agent',
          403,
        );
      }
      if (claimed) {
        booking.agentSeen = claimed.agentSeen;
        booking.agentSeenAt = claimed.agentSeenAt;
        booking.agentSeenBy = claimed.agentSeenBy;
      }
    }

    const imagePath = path.resolve(env.uploadDir, 'tickets', req.file.filename);
    const proofUrl = await uploadImage(imagePath);

    const now = new Date();
    booking.ticketProofImage = proofUrl;
    booking.ticketProofUploadedAt = now;
    booking.readyAt = now;
    booking.readyBy = req.user!.userId as any;
    if (booking.status !== 'issued') {
      booking.status = 'issued';
      booking.issuedBy = req.user!.userId as any;
      booking.issuedAt = now;
    }
    await booking.save();

    // The receipt is always available, even if the proof photo is later
    // removed or the booking is viewed offline.
    await ensureBookingReceipt(booking);

    const readyPayload = {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
      ticketProofImage: proofUrl,
    };
    emitToAgency(booking.agency.toString(), 'booking_ready', readyPayload);
    await emitToIndependentAgents(
      booking.agency,
      'booking_ready',
      readyPayload,
      req.user!.userId,
    );

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'issued',
      });
      emitToUser(booking.user.toString(), 'ticket_uploaded', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        ticketProofImage: proofUrl,
        receiptImage: booking.receiptImage,
      });
      await Notification.create({
        user: booking.user,
        booking: booking._id,
        type: 'ticket_uploaded',
        title: 'Your Ticket is Ready',
        message: `Your physical ticket for ${booking.referenceCode} has been issued. The photo proof is available in the app.`,
        metadata: { ticketProofImage: proofUrl, receiptImage: booking.receiptImage },
      });
    }

    return sendSuccess(res, { booking }, 'Ticket marked ready with proof');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function rejectBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const booking = await Booking.findById(id);
    if (!booking) return sendError(res, 'Booking not found', 404);
    const isCashPending =
      booking.status === 'confirmed' &&
      booking.paymentStatus === 'pending' &&
      (booking.paymentChannel === 'cash_at_station' ||
        booking.paymentMethod === 'cash');
    if (booking.status !== 'pending' && !isCashPending) {
      return sendError(res, 'Booking is not in pending status');
    }
    if (!reason) return sendError(res, 'Rejection reason is required');

    booking.status = 'rejected';
    booking.rejectionReason = reason;
    booking.rejectedBy = req.user!.userId as any;
    booking.rejectedAt = new Date();
    await booking.save();

    if (booking.paymentStatus === 'paid' && !booking.freeTicketUsed) {
      booking.paymentStatus = 'refunded';
      await booking.save();
    }

    emitToAgency(booking.agency.toString(), 'booking_rejected', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
      reason,
    });

    await notifyAgentsBookingClosed(booking, 'rejected', reason);

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'rejected',
        reason,
      });
      await Notification.create({
        user: booking.user,
        booking: booking._id,
        type: 'booking_rejected',
        title: 'Booking Rejected',
        message: `Your booking ${booking.referenceCode} has been rejected. Reason: ${reason}`,
      });
    }

    return sendSuccess(res, { booking }, 'Booking rejected');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function uploadTicket(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!req.file) return sendError(res, 'Ticket image is required');

    const booking = await Booking.findById(id);
    if (!booking) return sendError(res, 'Booking not found', 404);

    const imagePath = path.resolve(env.uploadDir, 'tickets', req.file.filename);
    const imageUrl = await uploadImage(imagePath);

    const ticketData = await generateSecureTicket(
      imagePath,
      booking.referenceCode,
      booking._id.toString(),
      booking.seatNumbers
    );

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    let ticket = await Ticket.findOne({ booking: booking._id });
    if (ticket) {
      ticket.imageUrl = imageUrl;
      ticket.watermarkUrl = ticketData.watermarkPath.startsWith('http') ? ticketData.watermarkPath : `${baseUrl}${ticketData.watermarkPath}`;
      ticket.qrCode = ticketData.qrDataUrl;
      ticket.hash = ticketData.hash;
      await ticket.save();
    } else {
      ticket = await Ticket.create({
        booking: booking._id,
        imageUrl,
        watermarkUrl: ticketData.watermarkPath.startsWith('http') ? ticketData.watermarkPath : `${baseUrl}${ticketData.watermarkPath}`,
        qrCode: ticketData.qrDataUrl,
        hash: ticketData.hash,
      });
    }

    booking.ticketImage = ticketData.watermarkPath.startsWith('http') ? ticketData.watermarkPath : `${baseUrl}${ticketData.watermarkPath}`;
    booking.ticketHash = ticketData.hash;
    await booking.save();

    emitToAgency(booking.agency.toString(), 'ticket_uploaded', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
    });

    if (booking.user) {
      emitToUser(booking.user.toString(), 'ticket_uploaded', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        ticketImage: booking.ticketImage,
      });
      await Notification.create({
        user: booking.user,
        booking: booking._id,
        type: 'ticket_uploaded',
        title: 'Ticket Ready',
        message: `Your ticket for booking ${booking.referenceCode} is now available.`,
      });
    }

    return sendSuccess(res, { ticket }, 'Ticket uploaded successfully');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function viewTicket(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id)
      .populate('agency', 'name logo')
      .populate('route', 'origin destination price estimatedDuration');

    if (!booking) return sendError(res, 'Booking not found', 404);

    // Verify ownership
    if (req.user?.role === 'user' || req.user?.role === 'regular_user') {
      const isOwner = booking.user?.toString() === req.user.userId;
      const isGuestMatch = booking.isGuest && booking.guestPhone && (
        booking.guestPhone === req.user.phone || booking.guestPhone === req.user.email
      );
      if (!isOwner && !isGuestMatch) {
        return sendError(res, 'Access denied', 403);
      }
    }

    // Never mint a ticket for an online booking whose payment was not confirmed.
    // Cash-at-station reservations are confirmed seats with an unpaid balance,
    // so their ticket is valid and available before payment at the station.
    const isConfirmedCashReservation =
      booking.paymentChannel === 'cash_at_station' && booking.status === 'confirmed';
    if (booking.paymentStatus !== 'paid' && !isConfirmedCashReservation) {
      return sendError(res, 'Ticket is not available yet — payment has not been confirmed.', 402);
    }

    // The fallback receipt must exist for every paid booking, even if no agent
    // has uploaded the physical-ticket photo yet.
    const receiptImage = await ensureBookingReceipt(booking);

    // Get or generate ticket
    let existingTicket = await Ticket.findOne({ booking: booking._id });

    if (!existingTicket || !existingTicket.imageUrl) {
      // Generate ticket on-the-fly if not exists
      try {
        // Fetch user profile for ticket data
        let ticketPassengerName = booking.passengerDetails?.[0]?.name;
        let ticketPassengerPhone = booking.passengerDetails?.[0]?.phone;
        if (booking.user) {
          const u = await User.findById(booking.user).select('name phone');
          if (u) {
            ticketPassengerName = ticketPassengerName || u.name;
            ticketPassengerPhone = ticketPassengerPhone || u.phone;
          }
        }

        const ticketData = await generateTicketImage({
          referenceCode: booking.referenceCode,
          origin: booking.origin,
          destination: booking.destination,
          pickupPoint: booking.pickupPoint,
          travelDate: new Date(booking.travelDate).toISOString().split('T')[0],
          travelTime: booking.travelTime,
          seats: booking.seats,
          seatNumbers: booking.seatNumbers,
          totalAmount: getBookingCustomerTotal(booking),
          passengerName: ticketPassengerName,
          passengerPhone: ticketPassengerPhone,
          agencyName: (booking.agency as any)?.name,
          paymentRef: booking.paymentRef,
          estimatedDuration: (booking.route as any)?.estimatedDuration,
        });

        const ticketFileName = `ticket-${booking.referenceCode}-${Date.now()}`;
        const ticketImageUrl = await uploadBuffer(ticketData.buffer, ticketFileName);

        if (existingTicket) {
          existingTicket.imageUrl = ticketImageUrl;
          existingTicket.watermarkUrl = ticketImageUrl;
          existingTicket.hash = ticketData.hash;
          await existingTicket.save();
        } else {
          existingTicket = await Ticket.create({
            booking: booking._id,
            imageUrl: ticketImageUrl,
            watermarkUrl: ticketImageUrl,
            qrCode: ticketData.hash,
            hash: ticketData.hash,
          });
        }

        await Booking.findByIdAndUpdate(booking._id, {
          ticketImage: ticketImageUrl,
          ticketHash: ticketData.hash,
        });
      } catch (genErr) {
        console.error('Ticket generation failed:', genErr);
        return sendError(res, 'Failed to generate ticket', 500);
      }
    }

    // Track view
    await Ticket.findByIdAndUpdate(existingTicket!._id, {
      $inc: { viewCount: 1 },
      lastViewedAt: new Date(),
    });

    return sendSuccess(res, {
      ticket: {
        imageUrl: existingTicket!.imageUrl,
        hash: existingTicket!.hash,
      },
      receiptImage,
      booking: {
        referenceCode: booking.referenceCode,
        origin: booking.origin,
        destination: booking.destination,
        pickupPoint: booking.pickupPoint,
        travelDate: booking.travelDate,
        travelTime: booking.travelTime,
        seats: booking.seats,
        seatNumbers: booking.seatNumbers,
        totalAmount: getBookingCustomerTotal(booking),
        passengerDetails: booking.passengerDetails,
        status: booking.status,
        paymentStatus: booking.paymentStatus,
        paymentChannel: booking.paymentChannel,
        paymentMethod: booking.paymentMethod,
        agentSeen: booking.agentSeen,
        readyAt: booking.readyAt,
        ticketProofImage: booking.ticketProofImage,
        receiptImage,
        agency: booking.agency,
      },
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function verifyTicket(req: AuthRequest, res: Response) {
  try {
    const { referenceCode } = req.params;
    const booking = await Booking.findOne({ referenceCode });
    if (!booking) return sendError(res, 'Booking not found', 404);

    const ticket = await Ticket.findOne({ booking: booking._id });
    if (!ticket) return sendError(res, 'Ticket not found', 404);

    // Return limited PII for public endpoint
    return sendSuccess(res, {
      valid: true,
      booking: {
        referenceCode: booking.referenceCode,
        status: booking.status,
        origin: booking.origin,
        destination: booking.destination,
        travelDate: booking.travelDate,
        travelTime: booking.travelTime,
        seats: booking.seats,
      },
      ticket: {
        imageUrl: ticket.watermarkUrl,
        viewCount: ticket.viewCount,
        hash: ticket.hash,
      },
    });
  } catch (error: any) {
    return sendError(res, 'Unable to verify ticket', 500);
  }
}

export async function getPickupAgentBookings(req: AuthRequest, res: Response) {
  try {
    if (!req.user?.agency) return sendError(res, 'No agency assigned', 400);

    const { route } = req.query;
    const filter: any = { 
      agency: req.user.agency,
      status: 'confirmed',
    };

    const now = new Date();
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date(todayStart);
    todayEnd.setDate(todayEnd.getDate() + 1);
    filter.travelDate = { $gte: todayStart, $lt: todayEnd };

    if (route) {
      const safeRoute = (route as string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { origin: new RegExp(safeRoute, 'i') },
        { destination: new RegExp(safeRoute, 'i') },
      ];
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
    const skip = (page - 1) * limit;

    const total = await Booking.countDocuments(filter);
    const bookings = await Booking.find(filter)
      .populate('user', 'name email phone')
      .populate('agency', 'name')
      .sort({ travelDate: 1 })
      .skip(skip)
      .limit(limit);

    return sendSuccess(res, { bookings, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgentBookings(req: AuthRequest, res: Response) {
  try {
    const agent = await User.findById(req.user!.userId).select('agency');
    if (!agent) return sendError(res, 'Agent not found', 404);

    const filter: any = await agencyFilterForAgent(agent);

    // Hide bookings another agent has already confirmed (claimed). The agent
    // who confirmed keeps seeing the booking and remains responsible for the
    // physical-ticket photo.
    filter.$and = [
      ...(Array.isArray(filter.$and) ? filter.$and : []),
      agentClaimFilter(agent._id),
    ];

    if (req.query.status) filter.status = req.query.status;

    if (req.query.startDate && req.query.endDate) {
      filter.travelDate = {
        $gte: new Date(req.query.startDate as string),
        $lte: new Date(req.query.endDate as string),
      };
    } else if (req.query.travelDate) {
      const d = new Date(req.query.travelDate as string);
      const next = new Date(d);
      next.setDate(next.getDate() + 1);
      filter.travelDate = { $gte: d, $lt: next };
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    if (req.query.today === 'true') {
      filter.travelDate = { $gte: today, $lt: tomorrow };
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const total = await Booking.countDocuments(filter);
    const bookings = await Booking.find(filter)
      .populate('user', 'name email phone')
      .populate('route', 'origin destination price via')
      .populate('agency', 'name')
      .populate('confirmedBy', 'name username')
      .populate('rejectedBy', 'name username')
      .populate('handledBy', 'name username')
      .populate('agentSeenBy', 'name username')
      .populate('readyBy', 'name username')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    return sendSuccess(res, { bookings, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function cancelBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id);
    if (!booking) return sendError(res, 'Booking not found', 404);

    if (req.user?.role === 'user' || req.user?.role === 'regular_user') {
      if (booking.user?.toString() !== req.user.userId) {
        return sendError(res, 'Access denied', 403);
      }
    }

    const now = new Date();
    const travelDate = new Date(booking.travelDate);
    const hoursUntilTravel = (travelDate.getTime() - now.getTime()) / (1000 * 60 * 60);

    if (hoursUntilTravel <= 0) {
      return sendError(res, 'Cannot cancel. The bus has already departed. The fare is forfeited.');
    }

    if (hoursUntilTravel < 24) {
      return sendError(res, 'Cancellation must be made at least 24 hours before departure.');
    }

    booking.status = 'cancelled';
    booking.paymentStatus = 'refunded';
    await booking.save();

    emitToAgency(booking.agency.toString(), 'booking_cancelled', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
    });

    await notifyAgentsBookingClosed(booking, 'cancelled');

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'cancelled',
      });
    }

    // Notify user
    if (booking.user) {
      await Notification.create({
        user: booking.user,
        booking: booking._id,
        type: 'booking_rejected',
        title: 'Booking Cancelled',
        message: `Your booking ${booking.referenceCode} has been cancelled.`,
      });
    }

    // Notify agency admin
    try {
      const agencyAdmin = await User.findOne({ agency: booking.agency, role: 'agency_admin' });
      if (agencyAdmin) {
        await Notification.create({
          user: agencyAdmin._id,
          booking: booking._id,
          type: 'booking_rejected',
          title: 'Booking Cancelled',
          message: `Booking ${booking.referenceCode} has been cancelled. Route: ${booking.origin} → ${booking.destination}.`,
        });
      }
    } catch (notifErr) {
      console.warn('Agency admin cancel notification failed:', notifErr);
    }

    // Notify system admin
    try {
      const systemAdmins = await User.find({ role: 'system_admin' }).select('_id');
      for (const admin of systemAdmins) {
        await Notification.create({
          user: admin._id,
          booking: booking._id,
          type: 'booking_rejected',
          title: 'Booking Cancelled',
          message: `Booking ${booking.referenceCode} cancelled. Route: ${booking.origin} → ${booking.destination}.`,
        });
      }
    } catch (notifErr) {
      console.warn('System admin cancel notification failed:', notifErr);
    }

    return sendSuccess(res, { booking }, 'Booking cancelled successfully');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Abandon a booking while its payment is still "processing" (shown on the
 * payment-waiting overlay). Unlike cancelBooking this has no 24h lead-time
 * rule and never marks anything "refunded" — nothing was paid yet. The booking
 * is cancelled and its seats are released (taken-seats only counts
 * confirmed/pending bookings).
 */
export async function abandonBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id);
    if (!booking) return sendError(res, 'Booking not found', 404);

    if (req.user?.role === 'user' || req.user?.role === 'regular_user') {
      if (booking.user?.toString() !== req.user.userId) {
        return sendError(res, 'Access denied', 403);
      }
    }

    if (booking.paymentStatus !== 'processing') {
      return sendError(res, 'This booking can only be cancelled while the payment is still processing.', 400);
    }

    booking.status = 'cancelled';
    booking.paymentStatus = 'failed';
    booking.payoutStatus = 'failed';
    await booking.save();

    emitToAgency(booking.agency.toString(), 'booking_cancelled', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
    });

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'cancelled',
      });
    }

    return sendSuccess(res, { booking }, 'Payment cancelled');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getTakenSeats(req: AuthRequest, res: Response) {
  try {
    const { agencyId, travelDate, travelTime, routeId } = req.query;
    if (!agencyId || !travelDate || !travelTime) {
      return sendError(res, 'agencyId, travelDate and travelTime are required');
    }
    const dateStart = new Date(travelDate as string);
    dateStart.setHours(0, 0, 0, 0);
    const dateEnd = new Date(dateStart);
    dateEnd.setDate(dateEnd.getDate() + 1);

    const bookings = await Booking.find({
      agency: agencyId,
      travelDate: { $gte: dateStart, $lt: dateEnd },
      travelTime: travelTime as string,
      ...(routeId ? { route: routeId } : {}),
      status: { $in: ['confirmed', 'pending'] },
      seatNumbers: { $exists: true, $not: { $size: 0 } },
    });

    const takenSeats = bookings.reduce((acc: string[], b) => {
      acc.push(...(b.seatNumbers || []));
      return acc;
    }, []);

    return sendSuccess(res, { takenSeats });
  } catch (error: any) {
    return sendError(res, 'Unable to get taken seats', 500);
  }
}

export async function getBookingsByAgency(_req: AuthRequest, res: Response) {
  try {
    const data = await Booking.aggregate([
      { $group: { _id: '$agency', count: { $sum: 1 } } },
      { $lookup: { from: 'agencies', localField: '_id', foreignField: '_id', as: 'agency' } },
      { $unwind: { path: '$agency', preserveNullAndEmptyArrays: true } },
      { $project: { agencyId: '$_id', agencyName: '$agency.name', count: 1, _id: 0 } },
      { $sort: { count: -1 } },
    ]);
    return sendSuccess(res, { bookingsByAgency: data });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Public endpoint: returns payment configuration for the frontend.
 * Exposes the merchant code, USSD template, and PawaPay fee rate so the
 * client can generate the correct USSD string and display accurate pricing.
 * No secrets are exposed — the merchant code is not sensitive (it is displayed
 * to customers on the USSD prompt).
 */
export async function getPaymentConfig(_req: AuthRequest, res: Response) {
  try {
    return sendSuccess(res, {
      merchantCode: env.momoMerchantCode,
      merchantName: env.momoMerchantName,
      ussdTemplate: env.momoUssdTemplate,
      serviceFeeRate: TICKET_PRICING.serviceFeeRate,
      depositRates: TICKET_PRICING.depositRate,
      payoutRates: TICKET_PRICING.payoutRate,
      payoutFixed: TICKET_PRICING.payoutFixed,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Public payment options for the traveller's location.
 *
 * Returns pawaPay's active countries/providers (cached), the country detected
 * from the `x-country-code` header / phone / locale (defaults to Rwanda) and
 * the FX table used to show the fare in RWF and the local currency.
 */
export async function getPaymentOptions(req: AuthRequest, res: Response) {
  try {
    const countries = await getPaymentCountries();

    const requested = normalizeCountryCode(
      (req.query.country as string) ||
        req.header('x-country-code') ||
        '',
    );
    const phone = (req.query.phone as string) || '';
    const fromPhone = countryFromPhone(phone);
    const fromLocale = countryFromLocale(req.header('accept-language'));

    // The account's phone is the strongest signal (it is what pays); the app's
    // locale/country hint comes next, then the request language.
    const detected =
      countries.find((country) => country.code === fromPhone) ||
      countries.find((country) => country.code === requested) ||
      countries.find((country) => country.code === fromLocale) ||
      countries.find((country) => country.code === 'RWA') ||
      countries[0];

    return sendSuccess(res, {
      detectedCountry: detected?.code || 'RWA',
      countries,
      rates: fxTable(),
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

// ── MoMo merchant-code payment review (system admin) ─────────────────────────
// Payments made via the MoMo merchant code are NOT verified automatically —
// they stay "pending" (paymentStatus: 'processing') until a system admin
// manually approves or rejects them here.

export async function getPendingMomoPayments(req: AuthRequest, res: Response) {
  try {
    const filter: any = { paymentChannel: 'momo_merchant', paymentStatus: 'processing' };
    if (!req.query.includeCancelled) {
      // Only live bookings by default — skip ones the customer already abandoned.
      filter.status = { $nin: ['cancelled', 'rejected'] };
    }

    const bookings = await Booking.find(filter)
      .populate('agency', 'name')
      .populate('route', 'origin destination via')
      .populate('user', 'name phone')
      .sort({ createdAt: 1 })
      .limit(100);

    return sendSuccess(res, { bookings, total: bookings.length });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

async function notifyMomoDecision(booking: any, approved: boolean, reason?: string) {
  if (!booking.user) return;
  await Notification.create({
    user: booking.user,
    booking: booking._id,
    type: approved ? 'booking_confirmed' : 'booking_rejected',
    title: approved ? 'Payment Approved' : 'Payment Rejected',
    message: approved
      ? `Your MoMo payment for booking ${booking.referenceCode} was verified. Your ticket is now available.`
      : `Your MoMo payment for booking ${booking.referenceCode} could not be verified.${reason ? ` Reason: ${reason}` : ''}`,
  });
}

export async function approveMomoPayment(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id)
      .populate('agency', 'name');
    if (!booking) return sendError(res, 'Booking not found', 404);

    if (booking.paymentChannel !== 'momo_merchant') {
      return sendError(res, 'Only MoMo merchant-code payments can be reviewed', 400);
    }
    if (booking.paymentStatus !== 'processing') {
      return sendError(res, `This payment is not pending review (current status: ${booking.paymentStatus})`, 400);
    }

    booking.paymentStatus = 'paid';
    booking.confirmedBy = req.user!.userId as any;
    booking.confirmedAt = new Date();
    booking.handledBy = req.user!.userId as any;
    await booking.save();

    // Verified payment -> credit the referring promoter and pay them out.
    // Idempotent: the unique index on PromoterCommission.booking makes repeat
    // calls a no-op.
    await captureCommissionAndSettle({
      bookingId: booking._id,
      actorId: req.user!.userId,
      source: 'momo_approval',
    }).catch((err) => {
      console.error('Promoter commission capture failed:', err?.message || err);
    });

    // Mint the ticket now that the payment is confirmed.
    let ticketError: string | null = null;
    try {
      const existingTicket = await Ticket.findOne({ booking: booking._id });
      if (!existingTicket || !existingTicket.imageUrl) {
        await issueTicketForBooking(booking, null);
      }
    } catch (err: any) {
      console.error('Ticket generation failed after MoMo approval:', err?.message || err);
      ticketError = 'Payment approved but ticket generation failed — it will be retried when the passenger opens the ticket.';
    }

    await notifyAgentsBookingPaid(booking);

    emitToAgency(booking.agency._id.toString(), 'booking_status', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
      status: booking.status,
    });

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'confirmed',
      });
    }

    await notifyMomoDecision(booking, true).catch(() => {});

    const updated = await Booking.findById(id).populate('agency', 'name');
    return sendSuccess(res, { booking: updated }, ticketError || 'MoMo payment approved and ticket issued');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function rejectMomoPayment(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const { reason } = req.body || {};
    const booking = await Booking.findById(id)
      .populate('agency', 'name');
    if (!booking) return sendError(res, 'Booking not found', 404);

    if (booking.paymentChannel !== 'momo_merchant') {
      return sendError(res, 'Only MoMo merchant-code payments can be reviewed', 400);
    }
    if (booking.paymentStatus !== 'processing') {
      return sendError(res, `This payment is not pending review (current status: ${booking.paymentStatus})`, 400);
    }

    booking.paymentStatus = 'failed';
    booking.status = 'cancelled';
    booking.rejectionReason = reason || 'MoMo payment could not be verified';
    booking.rejectedBy = req.user!.userId as any;
    booking.rejectedAt = new Date();
    booking.payoutStatus = 'failed';
    await booking.save();

    // A rejected payment never earns commission; reverse any captured row so a
    // previously-captured booking cannot leave a phantom credit.
    await reverseCommission({
      bookingId: booking._id,
      reason: 'momo_payment_rejected',
      actorId: req.user!.userId,
    }).catch(() => {});

    emitToAgency(booking.agency._id.toString(), 'booking_cancelled', {
      bookingId: booking._id,
      referenceCode: booking.referenceCode,
    });

    await notifyAgentsBookingClosed(booking, 'rejected', booking.rejectionReason);

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: 'cancelled',
        reason: booking.rejectionReason,
      });
    }

    await notifyMomoDecision(booking, false, booking.rejectionReason).catch(() => {});

    const updated = await Booking.findById(id).populate('agency', 'name');
    return sendSuccess(res, { booking: updated }, 'MoMo payment rejected and booking cancelled');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

// ── Manual "failed payment -> paid" override (system admin) ──────────────────
// A payment that pawaPay (or the MoMo review flow) marked as failed leaves the
// booking cancelled. A system admin can confirm that the money was received
// and mark the payment as paid here. This mirrors a normally-verified payment:
// the payment + booking are marked paid, the booking is confirmed, promoter
// commission is credited, and the ticket is generated.

export async function markFailedPaymentPaid(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const booking = await Booking.findById(id).populate('agency', 'name');
    if (!booking) return sendError(res, 'Booking not found', 404);

    if (booking.paymentStatus !== 'failed') {
      return sendError(
        res,
        `Only failed payments can be confirmed as paid (current status: ${booking.paymentStatus})`,
        400,
      );
    }

    const previousStatus = booking.status;
    const previousPaymentStatus = booking.paymentStatus;

    booking.paymentStatus = 'paid';
    // A failed payment cancels the booking; restore it to the state a normal
    // successful payment leaves behind. Never roll an already-issued ticket
    // backwards.
    if (booking.status !== 'issued') booking.status = 'confirmed';
    booking.confirmedBy = req.user!.userId as any;
    booking.confirmedAt = new Date();
    booking.handledBy = req.user!.userId as any;
    booking.rejectionReason = undefined;
    booking.rejectedBy = undefined;
    booking.rejectedAt = undefined;
    if (Number(booking.payoutAmount) > 0) {
      booking.payoutStatus = 'pending_disbursement';
    }

    // Keep the Payment row in sync with the booking. Failed collections still
    // have a Payment document; if it is missing, create an auditable manual one
    // so accounting/reporting sees the money.
    const paymentAmount = Number(booking.pricing?.customerTotal)
      || Math.round(Number(booking.totalAmount || 0) + Number(booking.systemFee || 0) + Number(booking.paymentFee || 0));
    let payment = await Payment.findOne({ booking: booking._id });
    if (payment) {
      payment.status = 'paid';
      payment.transactionId = payment.transactionId || `MANUAL-${Date.now()}`;
      await payment.save();
    } else {
      payment = await Payment.create({
        booking: booking._id,
        amount: Math.max(paymentAmount, 0),
        method: booking.paymentMethod || 'mom',
        phone: booking.contactPhone || booking.guestPhone || booking.passengerDetails?.[0]?.phone || '',
        status: 'paid',
        provider: 'manual_admin_confirmation',
        transactionId: `MANUAL-${Date.now()}`,
      });
    }
    booking.paymentRef = booking.paymentRef || payment._id.toString();
    await booking.save();

    await AuditLog.create({
      action: 'booking.payment_manually_confirmed',
      entityType: 'Booking',
      entityId: booking._id,
      actor: req.user!.userId,
      subject: booking.referenceCode,
      before: { paymentStatus: previousPaymentStatus, status: previousStatus },
      after: { paymentStatus: 'paid', status: booking.status, paymentId: payment._id.toString() },
    }).catch(() => {});

    // Verified money -> credit the referring promoter and pay them out.
    // Idempotent: a repeat approval cannot double-credit.
    await captureCommissionAndSettle({
      bookingId: booking._id,
      actorId: req.user!.userId,
      source: 'manual_payment_confirmation',
    }).catch((err) => {
      console.error('Promoter commission capture failed:', err?.message || err);
    });

    // Mint the ticket now that the payment is confirmed.
    let ticketError: string | null = null;
    try {
      const existingTicket = await Ticket.findOne({ booking: booking._id });
      if (!existingTicket || !existingTicket.imageUrl) {
        await issueTicketForBooking(booking, payment);
      }
    } catch (err: any) {
      console.error('Ticket generation failed after manual payment confirmation:', err?.message || err);
      ticketError = 'Payment confirmed but ticket generation failed — it will be retried when the ticket is opened.';
    }

    await notifyAgentsBookingPaid(booking);

    const agencyId = (booking.agency as any)?._id?.toString?.() || booking.agency?.toString?.();
    if (agencyId) {
      emitToAgency(agencyId, 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: booking.status,
      });
    }

    if (booking.user) {
      emitToUser(booking.user.toString(), 'booking_status', {
        bookingId: booking._id,
        referenceCode: booking.referenceCode,
        status: booking.status,
      });
      await Notification.create({
        user: booking.user,
        booking: booking._id,
        type: 'booking_confirmed',
        title: 'Payment Confirmed',
        message: `Your payment for booking ${booking.referenceCode} has been confirmed. Your ticket is now ready.`,
      }).catch((notifErr: any) => console.warn('Payment confirmation notification failed:', notifErr));
    }

    const [updated, ticket] = await Promise.all([
      Booking.findById(id).populate('agency', 'name'),
      Ticket.findOne({ booking: booking._id }),
    ]);

    return sendSuccess(
      res,
      {
        booking: updated,
        ticket: ticket ? { imageUrl: ticket.imageUrl, hash: ticket.hash } : null,
      },
      ticketError || 'Payment confirmed as paid and ticket issued',
    );
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
