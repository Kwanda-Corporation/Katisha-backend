import TaxiBooking, { ITaxiBooking } from '../models/TaxiBooking';
import TaxiTrip from '../models/TaxiTrip';
import TaxiMessage from '../models/TaxiMessage';
import User from '../models/User';
import Vehicle from '../models/Vehicle';
import DriverProfile from '../models/DriverProfile';
import { driverBookingActions, TaxiBookingStatus } from '../utils/taxiStatus';
import { approximatePoint, LngLat } from '../utils/taxiGeoMath';
import { getDrivingRoute } from './RoutingService';

export type TaxiBookingViewer = 'passenger' | 'driver' | 'admin';

/**
 * Contact and exact live position are only shared while the ride is active
 * after confirmation. Before confirmation (pending) and after the trip ends
 * (completed / cancelled / rejected / expired / no-show) they stay private.
 */
export const TAXI_CONTACT_REVEAL_STATUSES: readonly TaxiBookingStatus[] = [
  'confirmed',
  'driver_arrived',
  'passenger_onboard',
  'in_progress',
];

export function canRevealContact(status: TaxiBookingStatus): boolean {
  return TAXI_CONTACT_REVEAL_STATUSES.includes(status);
}

const CANCELLABLE_BY_PASSENGER: readonly TaxiBookingStatus[] = [
  'pending',
  'confirmed',
  'driver_arrived',
];

function num(value: unknown): number {
  return Number(value) || 0;
}

/**
 * Shapes taxi bookings for API responses, applying the privacy rules:
 *  - driver phone / passenger phone and exact live car position are included
 *    only for confirmed..in_progress bookings;
 *  - before confirmation a live trip exposes only an approximate car position;
 *  - after the trip ends live sharing stops (no live location in the payload).
 */
export async function serializeBookings(
  bookings: ITaxiBooking[],
  viewer: TaxiBookingViewer,
): Promise<any[]> {
  if (bookings.length === 0) return [];

  const tripIds = Array.from(new Set(bookings.map((b) => String(b.trip))));
  const userIds = Array.from(
    new Set([...bookings.map((b) => String(b.driver)), ...bookings.map((b) => String(b.passenger))]),
  );
  const vehicleIds = Array.from(new Set(bookings.map((b) => String(b.vehicle))));
  const driverIds = Array.from(new Set(bookings.map((b) => b.driver)));

  const [trips, users, vehicles, profiles] = await Promise.all([
    TaxiTrip.find({ _id: { $in: tripIds } }).lean(),
    User.find({ _id: { $in: userIds } }).select('name phone').lean(),
    Vehicle.find({ _id: { $in: vehicleIds } }).lean(),
    DriverProfile.find({ user: { $in: driverIds } })
      .select('user ratingAvg ratingCount tripsCompleted')
      .lean(),
  ]);

  const tripMap = new Map<string, any>(trips.map((t: any) => [String(t._id), t]));
  const userMap = new Map<string, any>(users.map((u: any) => [String(u._id), u]));
  const vehicleMap = new Map<string, any>(vehicles.map((v: any) => [String(v._id), v]));
  const profileMap = new Map<string, any>(profiles.map((p: any) => [String(p.user), p]));

  // Live pickup ETA: for a confirmed booking on a live trip, recompute the
  // driver's remaining road time to the pickup from the latest car position
  // (Mapbox Directions), so the tracking page shows the real minutes left.
  const livePickupMinutes = new Map<string, number>();
  await Promise.all(
    bookings.map(async (booking) => {
      if (viewer !== 'admin' && !canRevealContact(booking.status)) return;
      if (booking.status !== 'confirmed') return;
      const trip: any = tripMap.get(String(booking.trip));
      if (!trip || !(trip.status === 'boarding' || trip.status === 'in_progress')) return;
      const loc = trip.location?.coordinates as LngLat | undefined;
      if (!loc) return;
      try {
        const route = await getDrivingRoute([loc, booking.pickup.point.coordinates as LngLat]);
        livePickupMinutes.set(String(booking._id), Math.max(1, Math.ceil(route.durationSeconds / 60)));
      } catch {
        // Routing unavailable: keep the estimate stored on the booking.
      }
    }),
  );

  // Unread chat messages for this viewer (messages written by the other party).
  const unreadByBooking = new Map<string, number>();
  if (viewer === 'passenger' || viewer === 'driver') {
    const otherRole = viewer === 'passenger' ? 'driver' : 'passenger';
    const rows = await TaxiMessage.aggregate([
      {
        $match: {
          booking: { $in: bookings.map((b) => b._id) },
          senderRole: otherRole,
          readAt: null,
        },
      },
      { $group: { _id: '$booking', count: { $sum: 1 } } },
    ]);
    for (const row of rows) unreadByBooking.set(String(row._id), Number(row.count) || 0);
  }

  return bookings.map((booking) =>
    serializeOne(
      booking,
      viewer,
      { tripMap, userMap, vehicleMap, profileMap },
      livePickupMinutes.get(String(booking._id)),
      unreadByBooking.get(String(booking._id)) ?? 0,
    ),
  );
}

interface LookupMaps {
  tripMap: Map<string, any>;
  userMap: Map<string, any>;
  vehicleMap: Map<string, any>;
  profileMap: Map<string, any>;
}

function serializeOne(
  booking: ITaxiBooking,
  viewer: TaxiBookingViewer,
  maps: LookupMaps,
  liveEtaMinutes?: number,
  unreadMessages: number = 0,
) {
  const storedEta: any = booking.eta ?? null;
  const eta =
    storedEta || liveEtaMinutes !== undefined
      ? {
          pickupMinutes: liveEtaMinutes ?? storedEta?.pickupMinutes ?? null,
          tripMinutes: storedEta?.tripMinutes ?? null,
          arrivalAt: storedEta?.arrivalAt ?? null,
        }
      : null;
  const trip = maps.tripMap.get(String(booking.trip));
  const driverUser = maps.userMap.get(String(booking.driver));
  const passengerUser = maps.userMap.get(String(booking.passenger));
  const vehicle = maps.vehicleMap.get(String(booking.vehicle));
  const profile = maps.profileMap.get(String(booking.driver));

  const reveal = viewer === 'admin' || canRevealContact(booking.status);
  const tripLive = Boolean(trip && (trip.status === 'boarding' || trip.status === 'in_progress'));

  let liveLocation: { lng: number; lat: number; heading?: number | null; updatedAt?: string | null } | null = null;
  let approximateLocation: { lng: number; lat: number } | null = null;
  if (tripLive && trip?.location?.coordinates) {
    const point = trip.location.coordinates as LngLat;
    if (reveal) {
      liveLocation = {
        lng: point[0],
        lat: point[1],
        heading: trip.heading ?? null,
        updatedAt: trip.locationUpdatedAt ? new Date(trip.locationUpdatedAt).toISOString() : null,
      };
    } else {
      const approx = approximatePoint(point);
      approximateLocation = { lng: approx[0], lat: approx[1] };
    }
  }

  const pickupPoint = booking.pickup.point.coordinates as LngLat;
  const destinationPoint = booking.destination.point.coordinates as LngLat;
  const rating = booking.rating && Number((booking.rating as any).stars) > 0 ? booking.rating : null;

  return {
    id: String(booking._id),
    _id: booking._id,
    referenceCode: booking.referenceCode,
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    tripType: booking.tripType,
    passengers: booking.passengers,
    pickup: { name: booking.pickup.name, lng: pickupPoint[0], lat: pickupPoint[1] },
    destination: {
      name: booking.destination.name,
      lng: destinationPoint[0],
      lat: destinationPoint[1],
    },
    scheduledPickupAt: booking.scheduledPickupAt ?? null,
    requestedAt: booking.requestedAt,
    respondBy: booking.respondBy,
    createdAt: booking.createdAt,
    fare: booking.fare,
    detour: booking.detour ?? null,
    eta,
    timeline: booking.timeline ?? {},
    arrivedNotifiedAt: booking.arrivedNotifiedAt
      ? new Date(booking.arrivedNotifiedAt).toISOString()
      : null,
    enRouteAt: booking.enRouteAt ? new Date(booking.enRouteAt).toISOString() : null,
    unreadMessages,
    cancellation: booking.cancellation ?? null,
    rating,
    statusHistory: (booking.statusHistory ?? []).map((h) => ({
      status: h.status,
      at: h.at,
      byRole: h.byRole,
      reason: h.reason,
    })),
    paymentHistory: (booking.paymentHistory ?? []).map((h) => ({
      status: h.status,
      at: h.at,
      byRole: h.byRole,
      reason: h.reason,
      amount: h.amount,
    })),
    driver: {
      id: String(booking.driver),
      name: driverUser?.name || 'Katisha driver',
      ratingAvg: num(profile?.ratingAvg),
      ratingCount: num(profile?.ratingCount),
      tripsCompleted: num(profile?.tripsCompleted),
      // Exact contact only after confirmation and before the trip ends.
      ...(reveal && driverUser?.phone ? { phone: driverUser.phone } : {}),
    },
    vehicle: vehicle
      ? {
          id: String(vehicle._id),
          make: vehicle.make,
          modelName: vehicle.modelName,
          color: vehicle.color,
          plateNumber: vehicle.plateNumber,
          seats: vehicle.seats,
          carType: vehicle.carType,
          photo: vehicle.photo,
        }
      : null,
    passenger: {
      id: String(booking.passenger),
      name: passengerUser?.name || 'Passenger',
      ...(viewer !== 'passenger' && reveal && passengerUser?.phone
        ? { phone: passengerUser.phone }
        : {}),
    },
    trip: trip
      ? {
          id: String(trip._id),
          originName: trip.route?.originName,
          destinationName: trip.route?.destinationName,
          departureAt: trip.departureAt,
          status: trip.status,
          acceptingRequests: trip.acceptingRequests,
          routeGeometry: trip.route?.geometry?.coordinates ?? null,
          liveLocation,
          approximateLocation,
        }
      : null,
    canCancel: viewer === 'passenger' && CANCELLABLE_BY_PASSENGER.includes(booking.status),
    canRate: viewer === 'passenger' && booking.status === 'completed' && !rating,
    ...(viewer === 'driver' ? { driverActions: driverBookingActions(booking.status) } : {}),
    ...(viewer !== 'passenger' && !booking.holdReleased && booking.status === 'pending'
      ? { holdActive: true }
      : {}),
  };
}

/** Loads one booking and returns its serialized view for the given viewer. */
export async function loadBookingView(
  bookingId: string,
  viewer: TaxiBookingViewer,
): Promise<any | null> {
  const booking = await TaxiBooking.findById(bookingId);
  if (!booking) return null;
  const [view] = await serializeBookings([booking], viewer);
  return view;
}
