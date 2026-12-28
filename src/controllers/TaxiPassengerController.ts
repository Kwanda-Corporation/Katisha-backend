import { Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import Route from '../models/Route';
import User from '../models/User';
import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import TaxiTrip from '../models/TaxiTrip';
import TaxiBooking from '../models/TaxiBooking';
import { parseLngLatInput } from '../utils/taxiGeoInput';
import { isInsideRwanda, LngLat } from '../utils/taxiGeoMath';
import { normalizeRwPhone } from '../utils/phone';
import { generateTaxiBookingRef } from '../utils/generateRef';
import { generateAccessToken, generateRefreshToken } from '../utils/jwt';
import { serviceFeeFor } from '../utils/serviceFee';
import { quoteTaxiFare } from '../utils/taxiFare';
import { TaxiBookingStatus } from '../utils/taxiStatus';
import {
  getDrivingRoute,
  PlaceSearchUnavailableError,
  reverseGeocode,
  searchPlaces,
  RoutingUnavailableError,
} from '../services/RoutingService';
import {
  evaluateTrip,
  searchTaxiOptions,
  TAXI_ELIGIBILITY_MESSAGES,
  TaxiSearchMode,
} from '../services/TaxiEligibilityService';
import { getTaxiSettings } from '../services/TaxiSettingsService';
import { holdSeats, releaseSeats, transitionBookingAndReleaseSeats } from '../services/TaxiSeatService';
import { initiateTaxiPayment, refundTaxiBookingIfEligible } from '../services/TaxiPaymentService';
import { notifyTaxiUser } from '../services/TaxiNotificationService';
import { expireTaxiBookingIfDue } from '../services/TaxiSweeperService';
import { serializeBookings } from '../services/TaxiBookingViewService';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* -------------------------------------------------------------------------- */
/*                              Places & search                               */
/* -------------------------------------------------------------------------- */

/** GET /api/taxi/places?q=kamonyi&lng=..&lat=.. — Mapbox place search (Rwanda only). */
export async function searchTaxiPlaces(req: AuthRequest, res: Response) {
  try {
    const q = String(req.query.q ?? '').trim();
    if (q.length < 2) return sendSuccess(res, { places: [] });

    const proximal = parseLngLatInput({
      lng: Number(req.query.lng),
      lat: Number(req.query.lat),
    });
    const places = await searchPlaces(q, {
      proximity: proximal ?? undefined,
      limit: Number(req.query.limit) || 6,
    });
    return sendSuccess(res, { places });
  } catch (error: any) {
    if (error instanceof PlaceSearchUnavailableError) return sendError(res, error.message, 503);
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/places/reverse?lng=..&lat=.. — name a dragged map pin. */
export async function reverseTaxiPlace(req: AuthRequest, res: Response) {
  try {
    const point = parseLngLatInput({
      lng: Number(req.query.lng),
      lat: Number(req.query.lat),
    });
    if (!point) return sendError(res, 'Valid lng and lat are required');
    if (!isInsideRwanda(point)) {
      return sendError(res, 'Katisha taxis only operate within Rwanda', 400);
    }
    const place = await reverseGeocode(point);
    return sendSuccess(res, { place });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * Lists bus routes matching the journey names, as the "buses alongside taxis"
 * (or "buses only" for regional journeys) half of the search results.
 */
async function findBusOptions(
  originName: string,
  destinationName: string,
  region: 'rwanda' | 'regional',
) {
  if (!originName || !destinationName) return [];
  const originRegex = { $regex: escapeRegex(originName), $options: 'i' };
  const destRegex = { $regex: escapeRegex(destinationName), $options: 'i' };

  const routes = await Route.find({
    status: 'active',
    type: region === 'regional' ? 'east_africa' : 'intercity',
    $or: [
      { origin: originRegex, destination: destRegex },
      { origin: originRegex, via: destRegex },
      { via: originRegex, destination: destRegex },
    ],
  })
    .populate(
      'agency',
      'name logo rating reviewCount priceNote amenities highlighted phone provinces',
    )
    .sort({ price: 1 })
    .limit(20);

  return routes.map((route) => {
    const raw = route.toObject() as Record<string, any>;
    return {
      ...raw,
      effectivePrice: raw.price,
      systemFeePerSeat: serviceFeeFor(raw.price),
    };
  });
}

/**
 * POST /api/taxi/search
 *
 * Body: { pickup: {name?, lng, lat}, destination: {name?, lng, lat}, passengers,
 *         scheduledPickupAt? }
 *
 * Journey rule:
 *  - both points inside Rwanda  -> taxis (live cars on the road when no
 *    scheduledPickupAt is given, or scheduled trips for that day) AND bus
 *    options alongside;
 *  - anything crossing the border -> buses only (regional East-African routes).
 */
export async function searchTaxi(req: AuthRequest, res: Response) {
  try {
    const b = req.body ?? {};
    const pickup = parseLngLatInput(b.pickup);
    const destination = parseLngLatInput(b.destination);
    if (!pickup || !destination) {
      return sendError(res, 'Valid pickup and destination coordinates are required');
    }

    const passengers = Math.floor(Number(b.passengers));
    if (!Number.isFinite(passengers) || passengers < 1 || passengers > 8) {
      return sendError(res, 'Passengers must be a whole number between 1 and 8');
    }

    let scheduledPickupAt: Date | null = null;
    if (b.scheduledPickupAt) {
      scheduledPickupAt = new Date(String(b.scheduledPickupAt));
      if (Number.isNaN(scheduledPickupAt.getTime())) {
        return sendError(res, 'Invalid scheduled pickup time');
      }
      if (scheduledPickupAt.getTime() < Date.now() - 5 * 60_000) {
        return sendError(res, 'Scheduled pickup time must be in the future');
      }
    }

    const inRwanda = isInsideRwanda(pickup) && isInsideRwanda(destination);
    const region: 'rwanda' | 'regional' = inRwanda ? 'rwanda' : 'regional';

    const originName = String(b.originName ?? b.pickup?.name ?? '').trim();
    const destinationName = String(b.destinationName ?? b.destination?.name ?? '').trim();

    const mode: TaxiSearchMode = scheduledPickupAt ? 'scheduled' : 'live';

    // Compute the optional preview route alongside the taxi options so a slow
    // Mapbox Directions call never adds to the search latency.
    const previewPromise: Promise<{
      geometry: { type: string; coordinates: number[][] };
      distanceMeters: number;
      durationSeconds: number;
    } | null> = inRwanda
      ? getDrivingRoute([pickup, destination])
          .then((preview) => ({
            geometry: preview.geometry,
            distanceMeters: preview.distanceMeters,
            durationSeconds: preview.durationSeconds,
          }))
          .catch((err) => {
            if (err instanceof RoutingUnavailableError) return null;
            throw err;
          })
      : Promise.resolve(null);

    const [buses, taxiResult, previewRoute] = await Promise.all([
      findBusOptions(originName, destinationName, region),
      inRwanda
        ? searchTaxiOptions({
            pickup,
            destination,
            passengers,
            scheduledPickupAt,
          })
        : Promise.resolve({ mode, options: [] }),
      previewPromise,
    ]);

    return sendSuccess(res, {
      region,
      mode,
      taxis: inRwanda ? taxiResult.options : [],
      buses,
      taxiBookingAllowed: inRwanda,
      previewRoute,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/* -------------------------------------------------------------------------- */
/*                                 Bookings                                   */
/* -------------------------------------------------------------------------- */

/**
 * POST /api/taxi/bookings
 *
 * Body: { tripId, pickup: {name?, lng, lat}, destination: {name?, lng, lat},
 *         passengers, phone, method?: 'mom'|'airtel', provider? }
 *
 * Flow: re-check eligibility at request time -> atomically hold the seats ->
 * create the pending booking (60 s live / 2 h scheduled answer deadline) ->
 * start the Mobile Money collection -> notify the driver.
 *
 * Guests are welcome, exactly like the bus flow: no login is needed to
 * search or request. On the first booking the account is created (or matched
 * by phone number) and tokens are returned so the app signs the passenger in
 * automatically.
 */
export async function createTaxiBooking(req: AuthRequest, res: Response) {
  const authUser = req.user;
  try {
    const b = req.body ?? {};
    if (!b.tripId || !mongoose.isValidObjectId(b.tripId)) {
      return sendError(res, 'A valid tripId is required');
    }
    const pickup = parseLngLatInput(b.pickup);
    const destination = parseLngLatInput(b.destination);
    if (!pickup || !destination) {
      return sendError(res, 'Valid pickup and destination coordinates are required');
    }
    if (!isInsideRwanda(pickup) || !isInsideRwanda(destination)) {
      return sendError(res, 'Taxi bookings are only available for journeys within Rwanda');
    }

    const passengers = Math.floor(Number(b.passengers));
    if (!Number.isFinite(passengers) || passengers < 1 || passengers > 8) {
      return sendError(res, 'Passengers must be a whole number between 1 and 8');
    }

    const rawPhone = String(b.phone ?? '').trim();
    const phone = normalizeRwPhone(rawPhone) || (rawPhone.replace(/\D/g, '').length >= 9 ? rawPhone : '');
    if (!phone) return sendError(res, 'A valid Mobile Money phone number is required');

    // Resolve the passenger: signed-in account, or guest checkout (auto-login
    // on the first hire — the account is found by phone or created here).
    let userId: string;
    let guestUser: any = null;
    if (authUser?.userId) {
      userId = authUser.userId;
    } else {
      const guestName = String(b.passengerName ?? '').trim();
      if (guestName.length < 2) {
        return sendError(res, 'Enter the passenger name to continue.');
      }
      const phoneDigits = String(phone).replace(/\D/g, '');
      guestUser = await User.findOne({ phone: { $in: [String(phone), `+${phoneDigits}`, phoneDigits] } });
      if (!guestUser) {
        const baseUsername = `guest_${String(phone).replace(/\D/g, '')}`;
        let username = baseUsername;
        let counter = 1;
        while (await User.findOne({ username })) {
          username = `${baseUsername}${counter}`;
          counter += 1;
        }
        const randomPassword = crypto.randomBytes(16).toString('hex');
        guestUser = await User.create({
          username: username.toLowerCase(),
          password: await bcrypt.hash(randomPassword, 12),
          name: guestName,
          phone,
          role: 'user',
          language: 'en',
        });
      }
      userId = String(guestUser._id);
    }

    const method = b.method === 'airtel' ? 'airtel' : 'mom';
    const provider =
      typeof b.provider === 'string' && b.provider.trim()
        ? b.provider.trim().toUpperCase().slice(0, 40)
        : undefined;

    const trip = await TaxiTrip.findById(b.tripId);
    if (!trip) return sendError(res, 'Trip not found', 404);

    const mode: TaxiSearchMode =
      trip.status === 'scheduled'
        ? 'scheduled'
        : trip.status === 'boarding' || trip.status === 'in_progress'
          ? 'live'
          : (null as unknown as TaxiSearchMode);
    if (!mode) return sendError(res, 'This trip is no longer available for booking', 409);

    const now = new Date();
    const settings = await getTaxiSettings();
    const [driverProfile, vehicle] = await Promise.all([
      DriverProfile.findOne({ user: trip.driver, status: 'approved' }),
      Vehicle.findById(trip.vehicle),
    ]);

    const evaluation = await evaluateTrip({
      trip,
      driver: { id: String(trip.driver) },
      vehicle: { id: String(trip.vehicle) },
      pickup,
      destination,
      passengers,
      mode,
      now,
      settings,
      driverApproved: Boolean(driverProfile),
      vehicleApproved: vehicle?.status === 'approved',
    });
    if (!evaluation.eligible || !evaluation.option) {
      const reason = evaluation.reason ?? 'trip_not_bookable';
      return sendError(res, TAXI_ELIGIBILITY_MESSAGES[reason], 409, { reason });
    }
    const option = evaluation.option;

    const fare = quoteTaxiFare({
      tripType: trip.tripType,
      unitPrice: trip.pricePerSeat,
      privatePrice: trip.privatePrice,
      passengers,
      commissionRatePct: settings.commissionRatePct,
    });

    const respondBy = new Date(
      now.getTime() +
        (mode === 'live' ? settings.acceptWindowLiveSec : settings.acceptWindowScheduledSec) * 1000,
    );

    // Atomic seat hold: two simultaneous requests can never take the same seat.
    const heldTrip = await holdSeats(trip._id, passengers);
    if (!heldTrip) {
      return sendError(res, 'Not enough free seats are left on this trip', 409, {
        reason: 'seats_unavailable',
      });
    }

    let booking;
    try {
      booking = await TaxiBooking.create({
        referenceCode: generateTaxiBookingRef(),
        passenger: userId,
        trip: trip._id,
        driver: trip.driver,
        vehicle: trip.vehicle,
        ownerType: trip.ownerType,
        owner: trip.owner,
        tripType: trip.tripType,
        pickup: {
          name: b.pickup?.name ? String(b.pickup.name).trim().slice(0, 160) : undefined,
          point: { type: 'Point', coordinates: pickup },
        },
        destination: {
          name: b.destination?.name
            ? String(b.destination.name).trim().slice(0, 160)
            : undefined,
          point: { type: 'Point', coordinates: destination },
        },
        passengers,
        ...(mode === 'scheduled' ? { scheduledPickupAt: new Date(option.pickupAt) } : {}),
        requestedAt: now,
        respondBy,
        status: 'pending',
        statusHistory: [
          { status: 'pending', at: now, by: userId, byRole: 'passenger', reason: 'Booking requested' },
        ],
        paymentStatus: 'pending',
        paymentHistory: [
          {
            status: 'pending',
            at: now,
            by: userId,
            byRole: 'passenger',
            reason: 'Booking requested',
            amount: fare.total,
          },
        ],
        fare,
        detour: option.detour,
        eta: {
          ...(option.pickupMinutes !== undefined ? { pickupMinutes: option.pickupMinutes } : {}),
          tripMinutes: option.tripMinutes,
          arrivalAt: new Date(option.arrivalAt),
        },
      });
    } catch (createErr) {
      // Give the held seats straight back if the booking could not be saved.
      await releaseSeats(trip._id, passengers).catch(() => {});
      throw createErr;
    }

    // Start the Mobile Money collection. A failed payment can never be "paid".
    let payment: any;
    let paymentStatus: 'processing' | 'paid';
    try {
      const result = await initiateTaxiPayment({ booking, phone, method, provider });
      payment = result.payment;
      paymentStatus = result.status;
    } catch (payErr: any) {
      await transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to: 'cancelled',
        actorRole: 'system',
        reason: 'Payment could not be started',
        set: {
          'timeline.cancelledAt': new Date(),
          cancellation: {
            by: null,
            byRole: 'system',
            reason: 'Payment could not be started',
            at: new Date(),
          },
        },
      });
      return sendError(
        res,
        `Payment could not be started: ${payErr?.message || 'please try again'}`,
        402,
        { bookingId: String(booking._id), referenceCode: booking.referenceCode },
      );
    }

    // Tell the driver about the request (in-app + real-time/push).
    const pickupLabel = booking.pickup.name || 'the pickup point';
    const destLabel = booking.destination.name || 'the destination';
    await notifyTaxiUser({
      userId: trip.driver,
      type: 'taxi_request',
      title: `New request · ${mode === 'live' ? 'now' : 'scheduled'}`,
      message: `${pickupLabel} → ${destLabel} · ${passengers} seat${passengers > 1 ? 's' : ''} · Earn RWF ${fare.driverNet}`,
      taxiBooking: booking._id,
      trip: trip._id,
      data: {
        bookingId: String(booking._id),
        tripId: String(trip._id),
        referenceCode: booking.referenceCode,
        mode,
        pickup: booking.pickup.name,
        destination: booking.destination.name,
        passengers,
        expectedEarnings: fare.driverNet,
        totalFare: fare.total,
        detourSeconds: option.detour?.extraSeconds ?? 0,
        detourMeters: option.detour?.extraMeters ?? 0,
        pickupMinutes: option.pickupMinutes ?? null,
        respondBy: respondBy.toISOString(),
      },
    });

    // Re-read so the response reflects the payment transitions made above.
    const freshBooking = (await TaxiBooking.findById(booking._id)) ?? booking;
    const [view] = await serializeBookings([freshBooking], 'passenger');

    // Guest checkout: sign the new (or matched) passenger in automatically.
    let guestAuth: Record<string, any> | undefined;
    if (guestUser) {
      const tokenPayload = { userId: String(guestUser._id), role: guestUser.role || 'user', email: guestUser.email || '' };
      const accessToken = generateAccessToken(tokenPayload);
      const refreshToken = generateRefreshToken(tokenPayload);
      guestUser.refreshToken = refreshToken;
      await guestUser.save();
      guestAuth = {
        user: {
          id: String(guestUser._id),
          name: guestUser.name,
          username: guestUser.username,
          phone: guestUser.phone,
          role: guestUser.role || 'user',
          roles: Array.isArray(guestUser.roles) && guestUser.roles.length ? guestUser.roles : ['user'],
          language: guestUser.language || 'en',
        },
        accessToken,
        refreshToken,
      };
    }

    return sendSuccess(
      res,
      {
        booking: view,
        payment: {
          status: paymentStatus,
          amount: payment.amount,
          currency: payment.currency,
          method: payment.method,
          provider: payment.provider,
          depositId: payment.depositId,
        },
        ...(guestAuth ? { auth: guestAuth } : {}),
      },
      'Booking requested',
      201,
    );
  } catch (error: any) {
    return sendError(res, error.message || 'Could not request the trip', 500);
  }
}

/** GET /api/taxi/bookings?scope=active|history — the passenger's own taxi bookings. */
export async function listMyTaxiBookings(req: AuthRequest, res: Response) {
  try {
    const filter: Record<string, any> = { passenger: req.user!.userId };
    const scope = String(req.query.scope ?? '').toLowerCase();
    if (scope === 'active') {
      filter.status = { $in: ['pending', 'confirmed', 'driver_arrived', 'passenger_onboard', 'in_progress'] };
    } else if (scope === 'history') {
      filter.status = { $in: ['completed', 'rejected', 'expired', 'cancelled', 'no_show'] };
    }

    const bookings = await TaxiBooking.find(filter).sort({ createdAt: -1 }).limit(50);
    const expired = await expireWhereDue(bookings);
    const views = await serializeBookings(expired, 'passenger');
    return sendSuccess(res, { bookings: views });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** Lazily expires any pending booking in the list whose deadline has passed. */
async function expireWhereDue(bookings: any[]): Promise<any[]> {
  const now = new Date();
  return Promise.all(
    bookings.map(async (b) => {
      if (b.status === 'pending' && new Date(b.respondBy).getTime() <= now.getTime()) {
        await expireTaxiBookingIfDue(b, now);
        return (await TaxiBooking.findById(b._id)) ?? b;
      }
      return b;
    }),
  );
}

/** GET /api/taxi/bookings/:id — one booking (passenger view, privacy-filtered). */
export async function getMyTaxiBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Booking not found', 404);
    let booking = await TaxiBooking.findOne({ _id: id, passenger: req.user!.userId });
    if (!booking) return sendError(res, 'Booking not found', 404);

    if (booking.status === 'pending' && new Date(booking.respondBy).getTime() <= Date.now()) {
      await expireTaxiBookingIfDue(booking);
      booking = (await TaxiBooking.findById(booking._id)) ?? booking;
    }

    const [view] = await serializeBookings([booking], 'passenger');
    return sendSuccess(res, { booking: view });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/bookings/:id/cancel — passenger cancels before boarding.
 * The refund follows the policy (see utils/taxiRefundPolicy.ts): the provider
 * transaction fee is never refunded.
 */
export async function cancelMyTaxiBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    const userId = req.user!.userId;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Booking not found', 404);
    const booking = await TaxiBooking.findOne({ _id: id, passenger: userId });
    if (!booking) return sendError(res, 'Booking not found', 404);

    if (booking.status === 'pending' && new Date(booking.respondBy).getTime() <= Date.now()) {
      await expireTaxiBookingIfDue(booking);
      return sendError(res, 'This request already expired', 409, { reason: 'expired' });
    }

    const previousStatus: TaxiBookingStatus = booking.status;
    const now = new Date();
    const reason = String(req.body?.reason ?? '').trim().slice(0, 300) || 'Cancelled by passenger';

    const cancelled = await transitionBookingAndReleaseSeats({
      bookingId: booking._id,
      to: 'cancelled',
      actorRole: 'passenger',
      actorId: userId,
      reason,
      now,
      set: {
        'timeline.cancelledAt': now,
        cancellation: { by: userId, byRole: 'passenger', reason, at: now },
      },
    });
    if (!cancelled) {
      return sendError(
        res,
        'This trip can no longer be cancelled (the ride is already underway or the booking is closed)',
        409,
      );
    }

    const settings = await getTaxiSettings();
    const refund = await refundTaxiBookingIfEligible({
      booking: cancelled,
      trigger: 'passenger_cancelled',
      now,
      freeCancelBeforeMin: settings.freeCancelBeforeMin,
      bookingStatusAtCancellation: previousStatus,
    });

    await notifyTaxiUser({
      userId: cancelled.driver,
      type: 'taxi_trip_cancelled',
      title: 'Passenger cancelled',
      message: `The passenger cancelled ${cancelled.referenceCode} (${cancelled.pickup?.name || 'pickup'} → ${cancelled.destination?.name || 'destination'}). The seats are free again.`,
      taxiBooking: cancelled._id,
      trip: cancelled.trip,
      data: { bookingId: String(cancelled._id), reason: 'passenger_cancelled' },
    });

    const fresh = (await TaxiBooking.findById(cancelled._id)) ?? cancelled;
    const [view] = await serializeBookings([fresh], 'passenger');
    return sendSuccess(
      res,
      { booking: view, refund: refund ? { amount: refund.amount, status: refund.status, transactionFee: refund.transactionFee, nonRefundableFare: refund.nonRefundableFare } : null },
      refund && refund.amount > 0
        ? `Booking cancelled. RWF ${refund.amount} will be refunded (the transaction fee is not refundable).`
        : 'Booking cancelled',
    );
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** POST /api/taxi/bookings/:id/rate — rate the driver after a completed trip. */
export async function rateMyTaxiBooking(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Booking not found', 404);
    const booking = await TaxiBooking.findOne({ _id: id, passenger: req.user!.userId });
    if (!booking) return sendError(res, 'Booking not found', 404);
    if (booking.status !== 'completed') {
      return sendError(res, 'Only completed trips can be rated', 409);
    }
    if (booking.rating?.stars) return sendError(res, 'This trip has already been rated', 409);

    const stars = Math.floor(Number(req.body?.stars));
    if (!Number.isFinite(stars) || stars < 1 || stars > 5) {
      return sendError(res, 'Stars must be a whole number from 1 to 5');
    }
    const comment = req.body?.comment ? String(req.body.comment).trim().slice(0, 500) : undefined;

    booking.rating = { stars, comment, at: new Date() };
    await booking.save();

    // Keep the driver's public rating average up to date.
    const profile = await DriverProfile.findOne({ user: booking.driver });
    if (profile) {
      const count = profile.ratingCount + 1;
      const total = profile.ratingAvg * profile.ratingCount + stars;
      profile.ratingAvg = Math.round((total / count) * 100) / 100;
      profile.ratingCount = count;
      await profile.save();
    }

    const [view] = await serializeBookings([booking], 'passenger');
    return sendSuccess(res, { booking: view }, 'Thanks for rating your driver');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
