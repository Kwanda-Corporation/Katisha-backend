import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import TaxiTrip, { ITaxiTrip } from '../models/TaxiTrip';
import TaxiBooking, { ITaxiBooking } from '../models/TaxiBooking';
import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import User from '../models/User';
import Notification, { NotificationType } from '../models/Notification';
import { parseLngLatInput } from '../utils/taxiGeoInput';
import {
  haversineMeters,
  LngLat,
  polylineLengthMeters,
  snapPointToPolyline,
} from '../utils/taxiGeoMath';
import { TaxiBookingStatus } from '../utils/taxiStatus';
import {
  evaluateTrip,
  rwandaDayRange,
  TAXI_ELIGIBILITY_MESSAGES,
} from '../services/TaxiEligibilityService';
import { getTaxiSettings } from '../services/TaxiSettingsService';
import {
  releaseBookingSeats,
  transitionBooking,
  transitionBookingAndReleaseSeats,
} from '../services/TaxiSeatService';
import { refundTaxiBookingIfEligible } from '../services/TaxiPaymentService';
import { serializeBookings } from '../services/TaxiBookingViewService';
import { notifyTaxiUser } from '../services/TaxiNotificationService';
import { expireDueTaxiBookings, expireTaxiBookingIfDue } from '../services/TaxiSweeperService';
import { emitToUser } from '../services/SocketService';
import { getDrivingRoute, RoutingUnavailableError } from '../services/RoutingService';

/* -------------------------------------------------------------------------- */
/*                                  Helpers                                   */
/* -------------------------------------------------------------------------- */

async function findOwnedTrip(tripId: string, driverId: string): Promise<ITaxiTrip | null> {
  if (!mongoose.isValidObjectId(tripId)) return null;
  return TaxiTrip.findOne({ _id: tripId, driver: driverId });
}

async function findOwnedBooking(bookingId: string, driverId: string): Promise<ITaxiBooking | null> {
  if (!mongoose.isValidObjectId(bookingId)) return null;
  return TaxiBooking.findOne({ _id: bookingId, driver: driverId });
}

async function respondWithBooking(
  res: Response,
  booking: ITaxiBooking,
  message: string,
  statusCode = 200,
) {
  const fresh = (await TaxiBooking.findById(booking._id)) ?? booking;
  const [view] = await serializeBookings([fresh], 'driver');
  return sendSuccess(res, { booking: view }, message, statusCode);
}

/* -------------------------------------------------------------------------- */
/*                           Driver trip / going online                       */
/* -------------------------------------------------------------------------- */

/**
 * POST /api/taxi/driver/trips/:id/start — driver goes online for a trip.
 * The trip becomes `boarding` (live): location sharing and live booking start.
 */
export async function startTrip(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const trip = await findOwnedTrip(req.params.id, userId);
    if (!trip) return sendError(res, 'Trip not found', 404);

    if (trip.status === 'boarding' || trip.status === 'in_progress') {
      return sendSuccess(res, { trip }, 'Trip is already live');
    }
    if (trip.status !== 'scheduled') {
      return sendError(res, `A ${trip.status} trip cannot be started`, 409);
    }

    const [profile, vehicle] = await Promise.all([
      DriverProfile.findOne({ user: userId }),
      Vehicle.findById(trip.vehicle),
    ]);
    if (!profile || profile.status !== 'approved') {
      return sendError(res, 'Your driver account is not approved', 403);
    }
    if (!vehicle || vehicle.status !== 'approved') {
      return sendError(res, 'This vehicle is not approved', 403);
    }

    const now = new Date();
    if (new Date(trip.departureAt).getTime() - now.getTime() > 24 * 3600 * 1000) {
      return sendError(res, 'You can go online for a trip from 24 hours before departure', 409);
    }

    trip.status = 'boarding';
    trip.startedAt = trip.startedAt ?? now;
    trip.acceptingRequests = true;
    await trip.save();
    return sendSuccess(res, { trip }, 'You are online');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/driver/trips/:id/location — driver app reports the live
 * position while the trip is boarding / in progress. Passengers with a
 * confirmed booking receive it in real time; before confirmation they only
 * ever see an approximate position from search.
 */
/**
 * Auto-completes started rides whose passenger destination has been reached.
 *
 * Called on every driver location update: once the car is within
 * `autoCompleteRadiusM` of a booking's destination pin while the booking is
 * `in_progress`, the platform (system) marks it `completed`, bumps the
 * driver's completed-trips counter and notifies the passenger — the driver
 * never has to tap "done".
 */
async function autoCompleteBookingsAtDestination(
  trip: ITaxiTrip,
  coords: LngLat,
  now: Date,
): Promise<string[]> {
  const settings = await getTaxiSettings();
  const radiusM = settings.autoCompleteRadiusM;
  const started = await TaxiBooking.find({
    trip: trip._id,
    status: 'in_progress',
  }).select('_id destination');

  const completedIds: string[] = [];
  for (const booking of started) {
    const dest = booking.destination?.point?.coordinates as LngLat | undefined;
    if (!Array.isArray(dest) || dest.length !== 2) continue;
    if (haversineMeters(coords, dest) > radiusM) continue;

    const moved = await transitionBooking({
      bookingId: booking._id,
      to: 'completed',
      actorRole: 'system',
      actorId: null,
      reason: 'Arrived at destination',
      now,
      set: { 'timeline.completedAt': now },
    });
    if (!moved) continue;
    completedIds.push(String(moved._id));

    await DriverProfile.updateOne(
      { user: moved.driver },
      { $inc: { tripsCompleted: 1 } },
    ).catch(() => {});

    const destinationName = moved.destination?.name || 'your destination';
    await notifyTaxiUser({
      userId: moved.passenger,
      type: 'taxi_trip_completed',
      title: 'Trip completed',
      message: `You have arrived at ${destinationName}. Your receipt for ${moved.referenceCode} is ready — open the app to rate your driver.`,
      taxiBooking: moved._id,
      trip: moved.trip,
      data: { bookingId: String(moved._id), status: 'completed', auto: true },
    });
  }
  return completedIds;
}

export async function updateTripLocation(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const trip = await findOwnedTrip(req.params.id, userId);
    if (!trip) return sendError(res, 'Trip not found', 404);

    if (trip.status !== 'boarding' && trip.status !== 'in_progress') {
      return sendError(res, 'Go online for this trip before sharing your location', 409);
    }

    const coords = parseLngLatInput(req.body);
    if (!coords) return sendError(res, 'Valid lng and lat are required');

    const heading = Number(req.body?.heading);
    const speedKmh = Number(req.body?.speedKmh);
    trip.location = { type: 'Point', coordinates: coords };
    trip.locationUpdatedAt = new Date();
    if (Number.isFinite(heading)) trip.heading = ((heading % 360) + 360) % 360;
    if (Number.isFinite(speedKmh) && speedKmh >= 0) trip.speedKmh = speedKmh;
    await trip.save();

    // Finish any started ride whose passenger destination has been reached.
    const autoCompletedBookingIds = await autoCompleteBookingsAtDestination(
      trip,
      coords,
      trip.locationUpdatedAt,
    );

    // Share the exact position only with passengers whose booking is confirmed
    // and still active (never with pending requests, never after completion).
    const sharing = await TaxiBooking.find({
      trip: trip._id,
      status: { $in: ['confirmed', 'driver_arrived', 'passenger_onboard', 'in_progress'] },
    }).select('_id passenger');

    const payload = {
      tripId: String(trip._id),
      lng: coords[0],
      lat: coords[1],
      heading: trip.heading ?? null,
      speedKmh: trip.speedKmh ?? null,
      timestamp: trip.locationUpdatedAt.toISOString(),
    };
    for (const b of sharing) {
      emitToUser(String(b.passenger), 'taxi:location', { bookingId: String(b._id), ...payload });
    }

    return sendSuccess(
      res,
      { locationUpdatedAt: trip.locationUpdatedAt, autoCompletedBookingIds },
      autoCompletedBookingIds.length > 0 ? 'Location updated · trip completed' : 'Location updated',
    );
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** POST /api/taxi/driver/trips/:id/accepting — pause or resume new requests. */
export async function setTripAccepting(req: AuthRequest, res: Response) {
  try {
    const trip = await findOwnedTrip(req.params.id, req.user!.userId);
    if (!trip) return sendError(res, 'Trip not found', 404);
    if (typeof req.body?.accepting !== 'boolean') {
      return sendError(res, 'accepting must be true or false');
    }
    trip.acceptingRequests = req.body.accepting;
    await trip.save();
    return sendSuccess(res, { trip }, trip.acceptingRequests ? 'Accepting requests' : 'Requests paused');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/driver/trips/:id/cancel — driver cancels the trip (with an
 * optional breakdown flag). Every active booking is closed by the driver,
 * its seats released and the passenger refunded per policy: full fare minus
 * the provider fee before pickup; pro-rata retained distance for a breakdown
 * after pickup. A passenger no-show is not refunded.
 */
export async function cancelTrip(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const trip = await findOwnedTrip(req.params.id, userId);
    if (!trip) return sendError(res, 'Trip not found', 404);
    if (trip.status === 'completed' || trip.status === 'cancelled') {
      return sendError(res, `This trip is already ${trip.status}`, 409);
    }

    const now = new Date();
    const reason =
      String(req.body?.reason ?? '').trim().slice(0, 300) ||
      (req.body?.breakdown ? 'Vehicle breakdown' : 'Cancelled by driver');
    const breakdown = Boolean(req.body?.breakdown);
    const settings = await getTaxiSettings();

    const coords = (trip.route.geometry.coordinates as LngLat[]) ?? [];
    const routeLength = polylineLengthMeters(coords);
    const carSnap = trip.location?.coordinates
      ? snapPointToPolyline(trip.location.coordinates as LngLat, coords)
      : null;
    const completedFraction =
      routeLength > 0 && carSnap ? Math.min(1, Math.max(0, carSnap.alongMeters / routeLength)) : 0;

    const activeBookings = await TaxiBooking.find({
      trip: trip._id,
      status: { $in: ['pending', 'confirmed', 'driver_arrived', 'passenger_onboard', 'in_progress'] },
    });

    let cancelledCount = 0;
    for (const booking of activeBookings) {
      const wasOnboard =
        booking.status === 'passenger_onboard' || booking.status === 'in_progress';
      const to: TaxiBookingStatus = booking.status === 'pending' ? 'rejected' : 'cancelled';
      const trigger = breakdown
        ? wasOnboard
          ? 'vehicle_breakdown_after_pickup'
          : 'vehicle_breakdown_before_pickup'
        : 'driver_cancelled';

      const closed = await transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to,
        actorRole: 'driver',
        actorId: userId,
        reason,
        now,
        set: {
          'timeline.cancelledAt': now,
          cancellation: { by: userId, byRole: 'driver', reason, at: now },
        },
      });
      if (!closed) continue;
      cancelledCount += 1;

      await refundTaxiBookingIfEligible({
        booking: closed,
        trigger,
        now,
        freeCancelBeforeMin: settings.freeCancelBeforeMin,
        completedDistanceFraction:
          trigger === 'vehicle_breakdown_after_pickup' ? completedFraction : undefined,
      });

      await notifyTaxiUser({
        userId: closed.passenger,
        type: 'taxi_trip_cancelled',
        title: breakdown ? 'Vehicle breakdown — trip cancelled' : 'Trip cancelled by driver',
        message: breakdown
          ? `Your driver's vehicle broke down and ${closed.referenceCode} was cancelled. You will be refunded for the uncompleted part of the trip (the provider transaction fee is not refundable).`
          : `Your driver cancelled ${closed.referenceCode}. You will receive a full refund of the fare (the provider transaction fee is not refundable).`,
        taxiBooking: closed._id,
        trip: trip._id,
        data: { bookingId: String(closed._id), reason: breakdown ? 'breakdown' : 'driver_cancelled' },
      });
    }

    trip.status = 'cancelled';
    trip.cancelledBy = new mongoose.Types.ObjectId(userId);
    trip.cancelledByRole = 'driver';
    trip.cancelledAt = now;
    trip.cancelReason = reason;
    trip.acceptingRequests = false;
    await trip.save();

    return sendSuccess(
      res,
      { trip, cancelledBookings: cancelledCount },
      cancelledCount > 0
        ? `Trip cancelled. ${cancelledCount} passenger booking(s) closed and refunded per policy.`
        : 'Trip cancelled',
    );
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/driver/trips/:id/complete — end the trip. No passenger may
 * still be onboard; leftover pending/confirmed requests are closed and
 * refunded (minus the provider fee) since the driver can no longer serve them.
 */
export async function completeTrip(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const trip = await findOwnedTrip(req.params.id, userId);
    if (!trip) return sendError(res, 'Trip not found', 404);
    if (trip.status !== 'boarding' && trip.status !== 'in_progress') {
      return sendError(res, 'Only a live trip can be completed', 409);
    }

    const active = await TaxiBooking.find({
      trip: trip._id,
      status: { $in: ['pending', 'confirmed', 'driver_arrived', 'passenger_onboard', 'in_progress'] },
    });
    const onboard = active.filter(
      (b) => b.status === 'passenger_onboard' || b.status === 'in_progress',
    );
    if (onboard.length > 0) {
      return sendError(res, 'Complete or cancel the onboard passenger trips first', 409);
    }

    const now = new Date();
    const settings = await getTaxiSettings();
    for (const booking of active) {
      const to: TaxiBookingStatus = booking.status === 'pending' ? 'rejected' : 'cancelled';
      const closed = await transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to,
        actorRole: 'driver',
        actorId: userId,
        reason: 'Driver completed the trip before serving this request',
        now,
        set: {
          'timeline.cancelledAt': now,
          cancellation: {
            by: userId,
            byRole: 'driver',
            reason: 'Driver completed the trip',
            at: now,
          },
        },
      });
      if (!closed) continue;
      await refundTaxiBookingIfEligible({
        booking: closed,
        trigger: 'driver_cancelled',
        now,
        freeCancelBeforeMin: settings.freeCancelBeforeMin,
      });
      await notifyTaxiUser({
        userId: closed.passenger,
        type: 'taxi_trip_cancelled',
        title: 'Trip cancelled by driver',
        message: `The driver could not serve ${closed.referenceCode} and completed the trip. Your fare is refunded (the provider transaction fee is not refundable).`,
        taxiBooking: closed._id,
        trip: trip._id,
        data: { bookingId: String(closed._id), reason: 'driver_completed' },
      });
    }

    trip.status = 'completed';
    trip.completedAt = now;
    trip.acceptingRequests = false;
    await trip.save();

    return sendSuccess(res, { trip }, 'Trip completed');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/* -------------------------------------------------------------------------- */
/*                         Driver request inbox & actions                     */
/* -------------------------------------------------------------------------- */

/** GET /api/taxi/driver/requests — pending requests waiting for an answer. */
export async function listDriverRequests(req: AuthRequest, res: Response) {
  try {
    const now = new Date();
    // Any request past its deadline is expired before listing.
    await expireDueTaxiBookings(now);

    // Presence gate: an offline driver receives no requests.
    const profile = await DriverProfile.findOne({ user: req.user!.userId }).select('isOnline').lean();
    if (!profile?.isOnline) {
      return sendSuccess(res, { requests: [], serverTime: now.toISOString(), online: false });
    }

    const requests = await TaxiBooking.find({
      driver: req.user!.userId,
      status: 'pending',
      respondBy: { $gt: now },
    })
      .sort({ respondBy: 1 })
      .limit(30);

    const views = await serializeBookings(requests, 'driver');
    return sendSuccess(res, { requests: views, serverTime: now.toISOString(), online: true });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * GET /api/taxi/driver/bookings/:id/route?leg=pickup|destination
 *
 * Road route + ETA for the driver's navigation: car -> rider pickup while the
 * driver is on the way, or current position -> rider destination during the
 * trip. Uses the live car position shared by the driver app.
 */
export async function getDriverBookingRoute(req: AuthRequest, res: Response) {
  try {
    const booking = await findOwnedBooking(req.params.id, req.user!.userId);
    if (!booking) return sendError(res, 'Booking not found', 404);
    const trip = await TaxiTrip.findById(booking.trip);
    if (!trip) return sendError(res, 'Trip not found', 404);

    const requestedLeg = String(req.query.leg ?? '').toLowerCase();
    const leg: 'pickup' | 'destination' =
      requestedLeg === 'destination' || requestedLeg === 'pickup'
        ? requestedLeg
        : booking.status === 'passenger_onboard' || booking.status === 'in_progress'
          ? 'destination'
          : 'pickup';

    const pickup = booking.pickup.point.coordinates as LngLat;
    const destination = booking.destination.point.coordinates as LngLat;
    const car = trip.location?.coordinates as LngLat | undefined;

    let from: LngLat;
    let to: LngLat;
    if (leg === 'pickup') {
      if (!car) return sendError(res, 'No live location yet — go online so the car position is shared', 409);
      from = car;
      to = pickup;
    } else {
      from = car ?? pickup;
      to = destination;
    }

    try {
      const route = await getDrivingRoute([from, to]);
      return sendSuccess(res, {
        leg,
        geometry: route.geometry,
        distanceMeters: route.distanceMeters,
        durationSeconds: route.durationSeconds,
        minutes: Math.max(1, Math.ceil(route.durationSeconds / 60)),
      });
    } catch (err) {
      if (err instanceof RoutingUnavailableError) return sendError(res, err.message, 503);
      throw err;
    }
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/driver/bookings/:id/accept
 *
 * Re-checks, at accept time, that the car has not passed the pickup point and
 * the location is still fresh (for live bookings). If it has, the request is
 * expired and the seat released instead of being accepted.
 */
export async function acceptBooking(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const booking = await findOwnedBooking(req.params.id, userId);
    if (!booking) return sendError(res, 'Request not found', 404);

    const now = new Date();
    if (booking.status !== 'pending') {
      return sendError(res, `This request is already ${booking.status.replace(/_/g, ' ')}`, 409);
    }
    if (new Date(booking.respondBy).getTime() <= now.getTime()) {
      await expireTaxiBookingIfDue(booking, now);
      return sendError(res, 'This request has expired', 409, { reason: 'expired' });
    }

    const trip = await TaxiTrip.findById(booking.trip);
    if (!trip) return sendError(res, 'Trip not found', 404);

    const settings = await getTaxiSettings();
    const [profile, vehicle] = await Promise.all([
      DriverProfile.findOne({ user: userId }),
      Vehicle.findById(trip.vehicle),
    ]);

    const live = trip.status === 'boarding' || trip.status === 'in_progress';
    const mode = live ? 'live' : 'scheduled';
    const evaluation = await evaluateTrip({
      trip,
      driver: { id: userId, name: req.user!.email },
      vehicle: { id: String(trip.vehicle) },
      pickup: booking.pickup.point.coordinates as LngLat,
      destination: booking.destination.point.coordinates as LngLat,
      passengers: booking.passengers,
      mode,
      now,
      settings,
      driverApproved: profile?.status === 'approved',
      vehicleApproved: vehicle?.status === 'approved',
      // The seat for this booking is already held; re-check everything else.
      skipSeatCheck: true,
    });

    if (!evaluation.eligible) {
      const reason = evaluation.reason ?? 'trip_not_bookable';
      const message = TAXI_ELIGIBILITY_MESSAGES[reason];
      const expired = await transitionBookingAndReleaseSeats({
        bookingId: booking._id,
        to: 'expired',
        actorRole: 'system',
        reason: message,
        now,
        set: {
          'timeline.cancelledAt': now,
          cancellation: { by: null, byRole: 'system', reason: message, at: now },
        },
      });
      if (expired) {
        await refundTaxiBookingIfEligible({
          booking: expired,
          trigger: 'request_timeout',
          now,
          freeCancelBeforeMin: settings.freeCancelBeforeMin,
        });
        await notifyTaxiUser({
          userId: expired.passenger,
          type: 'taxi_request_expired',
          title: 'Request could not be accepted',
          message: `Your request ${expired.referenceCode} could not be accepted: ${message}. Any payment is refunded (the provider fee is not refundable) — please choose another car.`,
          taxiBooking: expired._id,
          trip: expired.trip,
          data: { bookingId: String(expired._id), reason },
        });
      }
      return sendError(res, message, 409, { reason });
    }

    const accepted = await transitionBooking({
      bookingId: booking._id,
      to: 'confirmed',
      actorRole: 'driver',
      actorId: userId,
      reason: 'Driver accepted the request',
      now,
      set: { 'timeline.acceptedAt': now },
    });
    if (!accepted) {
      return sendError(res, 'This request is no longer pending', 409);
    }

    const driver = await User.findById(userId).select('name phone');
    const plate = vehicle?.plateNumber || '';
    await notifyTaxiUser({
      userId: accepted.passenger,
      type: 'taxi_request_accepted',
      title: 'Driver confirmed your trip',
      message: `${driver?.name || 'Your driver'} accepted ${accepted.referenceCode}${plate ? ` (${plate})` : ''}.${driver?.phone ? ` Call ${driver.phone}` : ''}`,
      taxiBooking: accepted._id,
      trip: accepted.trip,
      data: {
        bookingId: String(accepted._id),
        tripId: String(accepted.trip),
        driverName: driver?.name || '',
        driverPhone: driver?.phone || '',
        plateNumber: plate,
      },
    });

    return respondWithBooking(res, accepted, 'Request accepted');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** POST /api/taxi/driver/bookings/:id/reject — decline a pending request. */
export async function rejectBooking(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const booking = await findOwnedBooking(req.params.id, userId);
    if (!booking) return sendError(res, 'Request not found', 404);
    if (booking.status !== 'pending') {
      return sendError(res, `This request is already ${booking.status.replace(/_/g, ' ')}`, 409);
    }

    const now = new Date();
    if (new Date(booking.respondBy).getTime() <= now.getTime()) {
      await expireTaxiBookingIfDue(booking, now);
      return sendError(res, 'This request has already expired', 409, { reason: 'expired' });
    }

    const reason =
      String(req.body?.reason ?? '').trim().slice(0, 300) || 'Driver declined the request';
    const rejected = await transitionBookingAndReleaseSeats({
      bookingId: booking._id,
      to: 'rejected',
      actorRole: 'driver',
      actorId: userId,
      reason,
      now,
    });
    if (!rejected) return sendError(res, 'This request is no longer pending', 409);

    const settings = await getTaxiSettings();
    await refundTaxiBookingIfEligible({
      booking: rejected,
      trigger: 'driver_rejected',
      now,
      freeCancelBeforeMin: settings.freeCancelBeforeMin,
    });

    await notifyTaxiUser({
      userId: rejected.passenger,
      type: 'taxi_request_rejected',
      title: 'Driver declined — other cars are available',
      message: `The driver declined ${rejected.referenceCode}. Your seat was released and any payment is refunded (the provider fee is not refundable). Please choose another car.`,
      taxiBooking: rejected._id,
      trip: rejected.trip,
      data: { bookingId: String(rejected._id), reason },
    });

    return respondWithBooking(res, rejected, 'Request rejected');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

interface StepOptions {
  to: TaxiBookingStatus;
  successMessage: string;
  notifyType: NotificationType;
  notifyTitle: string | ((booking: ITaxiBooking) => string);
  notifyMessage: (booking: ITaxiBooking) => string;
  set?: (now: Date) => Record<string, any>;
  validate?: (booking: ITaxiBooking, now: Date) => string | null;
  after?: (booking: ITaxiBooking, now: Date) => Promise<void>;
}

async function runBookingStep(req: AuthRequest, res: Response, options: StepOptions) {
  const userId = req.user!.userId;
  const booking = await findOwnedBooking(req.params.id, userId);
  if (!booking) return sendError(res, 'Booking not found', 404);

  const now = new Date();
  if (options.validate) {
    const problem = options.validate(booking, now);
    if (problem) return sendError(res, problem, 409);
  }

  const moved = await transitionBooking({
    bookingId: booking._id,
    to: options.to,
    actorRole: 'driver',
    actorId: userId,
    reason: options.successMessage,
    now,
    set: options.set ? options.set(now) : undefined,
  });
  if (!moved) {
    return sendError(
      res,
      `This booking is ${booking.status.replace(/_/g, ' ')} and cannot be marked as ${options.to.replace(/_/g, ' ')}`,
      409,
    );
  }

  if (options.after) await options.after(moved, now);

  await notifyTaxiUser({
    userId: moved.passenger,
    type: options.notifyType,
    title:
      typeof options.notifyTitle === 'function' ? options.notifyTitle(moved) : options.notifyTitle,
    message: options.notifyMessage(moved),
    taxiBooking: moved._id,
    trip: moved.trip,
    data: { bookingId: String(moved._id), status: moved.status },
  });

  return respondWithBooking(res, moved, options.successMessage);
}

/** POST /api/taxi/driver/bookings/:id/arrived — driver reached the pickup point. */
export async function markDriverArrived(req: AuthRequest, res: Response) {
  try {
    return await runBookingStep(req, res, {
      to: 'driver_arrived',
      successMessage: 'Marked as arrived at pickup',
      notifyType: 'taxi_driver_arrived',
      notifyTitle: 'Your driver has arrived',
      notifyMessage: (b) => `Your driver is at ${b.pickup.name || 'the pickup point'} for ${b.referenceCode}.`,
      set: (now) => ({ 'timeline.arrivedAt': now, arrivedNotifiedAt: now }),
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/driver/bookings/:id/en-route — the driver confirmed the
 * request and starts heading to the pickup. Recorded once and pushed to the
 * passenger ("Your driver is on the way").
 */
export async function markDriverEnRoute(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const booking = await findOwnedBooking(req.params.id, userId);
    if (!booking) return sendError(res, 'Booking not found', 404);
    if (booking.status !== 'confirmed') {
      return sendError(
        res,
        `This booking is ${booking.status.replace(/_/g, ' ')} and cannot be started now`,
        409,
      );
    }
    if (!booking.enRouteAt) {
      const now = new Date();
      booking.enRouteAt = now;
      await booking.save();
      const driver = await User.findById(userId).select('name').lean();
      await notifyTaxiUser({
        userId: booking.passenger,
        type: 'taxi_driver_en_route',
        title: 'Your driver is on the way',
        message: `${(driver as any)?.name || 'Your driver'} is on the way to ${booking.pickup?.name || 'your pickup point'} for ${booking.referenceCode}.`,
        taxiBooking: booking._id,
        trip: booking.trip,
        data: { bookingId: String(booking._id), status: booking.status, enRouteAt: now.toISOString() },
      });
    }
    return respondWithBooking(res, booking, 'Marked as on the way');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** POST /api/taxi/driver/bookings/:id/onboard — passenger is in the car. */
export async function markPassengerOnboard(req: AuthRequest, res: Response) {
  try {
    return await runBookingStep(req, res, {
      to: 'passenger_onboard',
      successMessage: 'Passenger onboard',
      notifyType: 'taxi_passenger_onboard',
      notifyTitle: 'Passenger onboard',
      notifyMessage: (b) => `You are onboard for ${b.referenceCode}. The trip starts when the driver sets off.`,
      set: (now) => ({ 'timeline.pickedUpAt': now }),
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/driver/bookings/:id/start — the journey is underway.
 *
 * This is the driver's "Start journey" action right after marking arrival at
 * the pickup: when the booking is still `driver_arrived` it boards the
 * passenger (`passenger_onboard`) and starts the ride (`in_progress`) in one
 * step. Calling it again from `passenger_onboard` just starts the ride.
 */
export async function startPassengerTrip(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const existing = await findOwnedBooking(req.params.id, userId);
    if (!existing) return sendError(res, 'Booking not found', 404);

    if (existing.status === 'driver_arrived') {
      const now = new Date();
      const boarded = await transitionBooking({
        bookingId: existing._id,
        to: 'passenger_onboard',
        actorRole: 'driver',
        actorId: userId,
        reason: 'Passenger onboard',
        now,
        set: { 'timeline.pickedUpAt': now },
      });
      if (!boarded) {
        return sendError(
          res,
          `This booking is ${existing.status.replace(/_/g, ' ')} and cannot be started now`,
          409,
        );
      }
    }

    return await runBookingStep(req, res, {
      to: 'in_progress',
      successMessage: 'Trip started',
      notifyType: 'taxi_trip_started',
      notifyTitle: 'Trip started',
      notifyMessage: (b) => `Your trip ${b.referenceCode} has started. Enjoy the ride.`,
      set: (now) => ({ 'timeline.startedAt': now }),
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** POST /api/taxi/driver/bookings/:id/complete — passenger reached destination. */
export async function completePassengerTrip(req: AuthRequest, res: Response) {
  try {
    return await runBookingStep(req, res, {
      to: 'completed',
      successMessage: 'Trip completed',
      notifyType: 'taxi_trip_completed',
      notifyTitle: 'Trip completed',
      notifyMessage: (b) =>
        `You have arrived. Your receipt for ${b.referenceCode} is ready — open the app to rate your driver.`,
      set: (now) => ({ 'timeline.completedAt': now }),
      after: async (booking) => {
        await DriverProfile.updateOne(
          { user: booking.driver },
          { $inc: { tripsCompleted: 1 } },
        ).catch(() => {});
      },
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * POST /api/taxi/driver/bookings/:id/no-show — passenger never showed up after
 * the driver waited the configured number of minutes. No refund (policy).
 */
export async function markPassengerNoShow(req: AuthRequest, res: Response) {
  try {
    const settings = await getTaxiSettings();
    const waitMs = settings.driverArrivalWaitMin * 60_000;
    return await runBookingStep(req, res, {
      to: 'no_show',
      successMessage: 'Marked as passenger no-show',
      notifyType: 'taxi_passenger_no_show',
      notifyTitle: 'Marked as no-show',
      notifyMessage: (b) =>
        `You were marked as a no-show for ${b.referenceCode}. Under the cancellation policy this trip is not refundable.`,
      validate: (booking, now) => {
        if (booking.status !== 'driver_arrived') {
          return 'Mark yourself as arrived at the pickup point before reporting a no-show';
        }
        const arrivedAt = booking.timeline?.arrivedAt
          ? new Date(booking.timeline.arrivedAt).getTime()
          : 0;
        if (now.getTime() < arrivedAt + waitMs) {
          return `You can only report a no-show after waiting ${settings.driverArrivalWaitMin} minutes at the pickup point`;
        }
        return null;
      },
      after: async (booking) => {
        // Seats go back to the trip; the fare is retained (non-refundable no-show).
        await releaseBookingSeats(booking);
      },
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/driver/bookings?scope=active|history — the driver's bookings. */
/** GET /api/taxi/driver/bookings/:id — one booking from the driver's side. */
export async function getDriverBooking(req: AuthRequest, res: Response) {
  try {
    const booking = await findOwnedBooking(req.params.id, req.user!.userId);
    if (!booking) return sendError(res, 'Booking not found', 404);
    return respondWithBooking(res, booking, 'Booking loaded');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function listDriverBookings(req: AuthRequest, res: Response) {
  try {
    const filter: Record<string, any> = { driver: req.user!.userId };
    const scope = String(req.query.scope ?? '').toLowerCase();
    if (scope === 'active') {
      filter.status = { $in: ['confirmed', 'driver_arrived', 'passenger_onboard', 'in_progress'] };
    } else if (scope === 'history') {
      filter.status = { $in: ['completed', 'rejected', 'expired', 'cancelled', 'no_show'] };
    } else if (scope === 'requests') {
      filter.status = 'pending';
    }
    const bookings = await TaxiBooking.find(filter).sort({ createdAt: -1 }).limit(100);
    const views = await serializeBookings(bookings, 'driver');
    return sendSuccess(res, { bookings: views });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/driver/trips/:id/bookings — passengers on one of my trips. */
export async function listTripBookings(req: AuthRequest, res: Response) {
  try {
    const trip = await findOwnedTrip(req.params.id, req.user!.userId);
    if (!trip) return sendError(res, 'Trip not found', 404);
    const bookings = await TaxiBooking.find({ trip: trip._id })
      .sort({ createdAt: -1 })
      .limit(100);
    const views = await serializeBookings(bookings, 'driver');
    return sendSuccess(res, { bookings: views });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/driver/earnings — trip history and earnings after commission. */
export async function getDriverEarnings(req: AuthRequest, res: Response) {
  try {
    const completed = await TaxiBooking.find({
      driver: req.user!.userId,
      status: 'completed',
    })
      .sort({ 'timeline.completedAt': -1 })
      .limit(500)
      .lean();

    type Row = (typeof completed)[number];
    const summarize = (rows: Row[]) => ({
      trips: rows.length,
      gross: rows.reduce((sum, b) => sum + Number(b.fare?.total || 0), 0),
      commission: rows.reduce((sum, b) => sum + Number(b.fare?.commission || 0), 0),
      net: rows.reduce((sum, b) => sum + Number(b.fare?.driverNet || 0), 0),
    });

    const now = new Date();
    const dayStart = rwandaDayRange(now).start.getTime();
    const weekStart = now.getTime() - 7 * 24 * 3600 * 1000;
    const monthStart = now.getTime() - 30 * 24 * 3600 * 1000;
    const completedAtMs = (b: Row) =>
      b.timeline?.completedAt ? new Date(b.timeline.completedAt).getTime() : 0;

    const recent = completed.slice(0, 30).map((b) => ({
      bookingId: String(b._id),
      referenceCode: b.referenceCode,
      completedAt: b.timeline?.completedAt ?? null,
      tripType: b.tripType,
      pickup: b.pickup?.name || null,
      destination: b.destination?.name || null,
      passengers: b.passengers,
      gross: b.fare.total,
      commission: b.fare.commission,
      net: b.fare.driverNet,
      currency: b.fare.currency,
    }));

    return sendSuccess(res, {
      currency: 'RWF',
      totals: summarize(completed),
      today: summarize(completed.filter((b) => completedAtMs(b) >= dayStart)),
      week: summarize(completed.filter((b) => completedAtMs(b) >= weekStart)),
      month: summarize(completed.filter((b) => completedAtMs(b) >= monthStart)),
      recent,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/* -------------------------------------------------------------------------- */
/*            Driver-side notification list helper (used by tests)            */
/* -------------------------------------------------------------------------- */

/** Marks a driver's unread taxi notifications as read (inbox convenience). */
export async function markTaxiNotificationsRead(req: AuthRequest, res: Response) {
  try {
    await Notification.updateMany(
      { user: req.user!.userId, isRead: false, type: { $regex: '^taxi_' } },
      { $set: { isRead: true } },
    );
    return sendSuccess(res, { ok: true }, 'Notifications marked as read');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
