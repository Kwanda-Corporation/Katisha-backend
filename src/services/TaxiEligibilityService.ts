import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import TaxiTrip, { ITaxiTrip } from '../models/TaxiTrip';
import { getTaxiSettings, TaxiSettings } from './TaxiSettingsService';
import { DrivingRoute, getDrivingRoute, RoutingUnavailableError } from './RoutingService';
import {
  approximatePoint,
  LngLat,
  polylineLengthMeters,
  snapPointToPolyline,
} from '../utils/taxiGeoMath';
import { TaxiTripType } from '../utils/taxiStatus';

/**
 * Live-booking eligibility engine.
 *
 * A trip is offered (and a booking is accepted) only when every rule holds:
 *  - shared trip with enough free seats (live bookings are never private);
 *  - the driver is still accepting requests;
 *  - the car's location is fresh (<= `locationStaleSec`);
 *  - the car has NOT yet passed the pickup point along the route geometry;
 *  - the pickup lies on the route or within `maxDetourKm` of added road detour;
 *  - the passenger's destination is ahead of the pickup and on the way;
 *  - arrival/detour times come from road routing (Mapbox Directions), never
 *    straight-line distance.
 */

export type TaxiSearchMode = 'live' | 'scheduled';

export type EligibilityFailureReason =
  | 'driver_not_approved'
  | 'vehicle_not_approved'
  | 'route_missing'
  | 'seats_unavailable'
  | 'trip_not_bookable'
  | 'not_shared'
  | 'not_accepting_requests'
  | 'location_missing'
  | 'location_stale'
  | 'pickup_passed'
  | 'pickup_too_far'
  | 'destination_too_far'
  | 'destination_behind_pickup'
  | 'time_mismatch'
  | 'detour_too_large'
  | 'routing_unavailable';

export interface TaxiOption {
  tripId: string;
  mode: TaxiSearchMode;
  tripType: TaxiTripType;
  driver: {
    id: string;
    name: string;
    ratingAvg: number;
    ratingCount: number;
  };
  vehicle: {
    id: string;
    make: string;
    modelName: string;
    color?: string;
    plateNumber: string;
    seats: number;
    carType: string;
    photo?: string;
  };
  trip: {
    originName: string;
    destinationName: string;
    departureAt: string;
    status: string;
  };
  pricePerSeat: number;
  privatePrice?: number;
  totalPrice: number;
  currency: 'RWF';
  seatsAvailable: number;
  /** Live only: minutes until the car reaches the pickup point. */
  pickupMinutes?: number;
  /** Estimated time the car reaches the passenger's pickup point. */
  pickupAt: string;
  tripMinutes: number;
  arrivalAt: string;
  detour?: { extraMeters: number; extraSeconds: number };
  /** Live only: approximate (rounded) car position for drawing before confirmation. */
  carLocation?: { lng: number; lat: number };
  pickup: { lng: number; lat: number };
  destination: { lng: number; lat: number };
}

export interface EvaluateTripInput {
  trip: ITaxiTrip;
  driver: { id?: string; name?: string; ratingAvg?: number; ratingCount?: number };
  vehicle: {
    id?: string;
    make?: string;
    modelName?: string;
    color?: string;
    plateNumber?: string;
    seats?: number;
    carType?: string;
    photo?: string;
  };
  pickup: LngLat;
  destination: LngLat;
  passengers: number;
  mode: TaxiSearchMode;
  now: Date;
  settings: TaxiSettings;
  driverApproved: boolean;
  vehicleApproved: boolean;
  /** Scheduled search: the pickup time the passenger asked for (hour step). */
  requestedPickupAt?: Date;
  /**
   * Acceptance re-check: the seats are already held by this booking, so the
   * remaining-seats check is skipped; every other rule still applies.
   */
  skipSeatCheck?: boolean;
}

export interface EvaluateTripResult {
  eligible: boolean;
  option?: TaxiOption;
  reason?: EligibilityFailureReason;
}

/** Human-readable message for each eligibility failure (shown to passengers). */
export const TAXI_ELIGIBILITY_MESSAGES: Record<EligibilityFailureReason, string> = {
  driver_not_approved: 'This driver is not approved to take passengers',
  vehicle_not_approved: 'This vehicle is not approved yet',
  route_missing: 'This trip has no usable route',
  seats_unavailable: 'Not enough free seats are left on this trip',
  trip_not_bookable: 'This trip is no longer available for booking',
  not_shared: 'Live booking is only available on shared trips',
  not_accepting_requests: 'The driver is not accepting requests right now',
  location_missing: 'The driver has not shared a location yet',
  location_stale: "The driver's location is out of date — try again in a moment",
  pickup_passed: 'This car has already passed the pickup point',
  pickup_too_far: 'The pickup point is too far from this trip’s route',
  destination_too_far: 'Your destination is too far from this trip’s route',
  destination_behind_pickup: 'Your destination is not on the way',
  time_mismatch: 'This trip does not run at the chosen time',
  detour_too_large: 'This trip cannot detour to your pickup and drop-off',
  routing_unavailable: 'Routing is unavailable right now — please try again',
};

/**
 * How far (minutes) a scheduled trip's estimated time at the passenger's
 * pickup may differ from the pickup time the passenger asked for.
 */
export const SCHEDULED_PICKUP_WINDOW_MIN = 120;

/** Minimum distance the destination must be ahead of the pickup. */
const MIN_AHEAD_METERS = 60;
/**
 * How far past the pickup the car may be before it counts as "passed".
 * A car sitting exactly at the pickup point (or a few metres beyond, within
 * GPS noise) has not passed it yet; beyond this tolerance it has.
 */
const PASSED_TOLERANCE_METERS = 30;
/** Cheap pre-filter slack before the authoritative road-detour check. */
const SNAP_PREFILTER_SLACK_METERS = 700;

function fail(reason: EligibilityFailureReason): EvaluateTripResult {
  return { eligible: false, reason };
}

function ceilMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

/** Day bounds (UTC+2, Africa/Kigali) for a scheduled departure date. */
export function rwandaDayRange(date: Date): { start: Date; end: Date } {
  const shifted = new Date(date.getTime() + 2 * 3600 * 1000);
  const start = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) -
      2 * 3600 * 1000,
  );
  return { start, end: new Date(start.getTime() + 24 * 3600 * 1000 - 1) };
}

/**
 * Evaluates one trip for a passenger's pickup/destination. Returns the priced
 * option when every rule holds, otherwise the first rule that failed.
 */
export async function evaluateTrip(input: EvaluateTripInput): Promise<EvaluateTripResult> {
  const { trip, pickup, destination, passengers, mode, now, settings } = input;

  if (!input.driverApproved) return fail('driver_not_approved');
  if (!input.vehicleApproved) return fail('vehicle_not_approved');

  const coords: LngLat[] =
    (trip.route?.geometry?.coordinates as LngLat[] | undefined) ?? [];
  const routeLength = polylineLengthMeters(coords);
  if (coords.length < 2 || routeLength <= 0) return fail('route_missing');

  if (!input.skipSeatCheck && trip.seatsAvailable < passengers) return fail('seats_unavailable');

  if (mode === 'live') {
    if (trip.tripType !== 'shared') return fail('not_shared');
    if (trip.status !== 'boarding' && trip.status !== 'in_progress') {
      return fail('trip_not_bookable');
    }
    if (!trip.acceptingRequests) return fail('not_accepting_requests');
    if (!trip.location?.coordinates || !trip.locationUpdatedAt) return fail('location_missing');
    const ageMs = now.getTime() - new Date(trip.locationUpdatedAt).getTime();
    if (ageMs > settings.locationStaleSec * 1000) return fail('location_stale');
  } else {
    if (trip.status !== 'scheduled') return fail('trip_not_bookable');
    const departure = new Date(trip.departureAt).getTime();
    // A departure more than 5 minutes in the past is no longer bookable as scheduled.
    if (departure < now.getTime() - 5 * 60_000) return fail('trip_not_bookable');
    if (trip.tripType === 'private' && !(Number(trip.privatePrice) > 0)) {
      return fail('trip_not_bookable');
    }
  }

  const maxDetourMeters = settings.maxDetourKm * 1000;
  const pickupSnap = snapPointToPolyline(pickup, coords);
  const destSnap = snapPointToPolyline(destination, coords);
  if (!pickupSnap || !destSnap) return fail('route_missing');

  if (pickupSnap.offsetMeters > maxDetourMeters + SNAP_PREFILTER_SLACK_METERS) {
    return fail('pickup_too_far');
  }
  if (destSnap.offsetMeters > maxDetourMeters + SNAP_PREFILTER_SLACK_METERS) {
    return fail('destination_too_far');
  }
  if (destSnap.alongMeters <= pickupSnap.alongMeters + MIN_AHEAD_METERS) {
    return fail('destination_behind_pickup');
  }

  const tripSegmentDistance = destSnap.alongMeters - pickupSnap.alongMeters;

  let tripPart: DrivingRoute;
  let pickupAtMs: number;
  let pickupMinutes: number | undefined;
  let detour: { extraMeters: number; extraSeconds: number };
  let carLocation: { lng: number; lat: number } | undefined;

  try {
    if (mode === 'live') {
      const carPos = trip.location!.coordinates as LngLat;
      const carSnap = snapPointToPolyline(carPos, coords);
      if (!carSnap) return fail('route_missing');
      // THE rule: the car must not have passed the pickup point yet. A car
      // sitting exactly at the pickup (within GPS tolerance) has not passed it.
      if (carSnap.alongMeters > pickupSnap.alongMeters + PASSED_TOLERANCE_METERS) {
        return fail('pickup_passed');
      }

      // Route to the passenger's ACTUAL pickup/destination points (the provider
      // snaps them to the nearest road itself), so the detour includes any
      // spur from the main road to the pin on both legs.
      const [toPickup, direct, withPassenger, part] = await Promise.all([
        getDrivingRoute([carPos, pickup]),
        getDrivingRoute([carPos, destination]),
        getDrivingRoute([carPos, pickup, destination]),
        getDrivingRoute([pickup, destination]),
      ]);
      tripPart = part;

      const extraMeters = Math.max(0, withPassenger.distanceMeters - direct.distanceMeters);
      const extraSeconds = Math.max(0, withPassenger.durationSeconds - direct.durationSeconds);
      if (extraMeters > maxDetourMeters) return fail('detour_too_large');

      detour = { extraMeters, extraSeconds };
      pickupMinutes = ceilMinutes(toPickup.durationSeconds);
      pickupAtMs = now.getTime() + toPickup.durationSeconds * 1000;
      const approx = approximatePoint(carPos);
      carLocation = { lng: approx[0], lat: approx[1] };
    } else {
      const origin = trip.route.origin.coordinates as LngLat;
      const [fromOrigin, part] = await Promise.all([
        getDrivingRoute([origin, pickup]),
        getDrivingRoute([pickup, destination]),
      ]);
      tripPart = part;

      const extraMeters = Math.max(0, tripPart.distanceMeters - tripSegmentDistance);
      if (extraMeters > maxDetourMeters) return fail('detour_too_large');

      const plannedSpeedMps =
        trip.route.durationSeconds > 0 ? trip.route.distanceMeters / trip.route.durationSeconds : 10;
      const plannedSeconds = tripSegmentDistance / Math.max(1, plannedSpeedMps);
      const extraSeconds = Math.max(0, tripPart.durationSeconds - plannedSeconds);
      detour = { extraMeters, extraSeconds };

      pickupAtMs = new Date(trip.departureAt).getTime() + fromOrigin.durationSeconds * 1000;
      if (pickupAtMs < now.getTime()) {
        // The scheduled car would already have passed the pickup by now: treat as live.
        return fail('pickup_passed');
      }
      // Only offer trips whose estimated time at this pickup matches the hour asked for.
      if (
        input.requestedPickupAt &&
        Math.abs(pickupAtMs - input.requestedPickupAt.getTime()) >
          SCHEDULED_PICKUP_WINDOW_MIN * 60_000
      ) {
        return fail('time_mismatch');
      }
    }
  } catch (err) {
    if (err instanceof RoutingUnavailableError) return fail('routing_unavailable');
    throw err;
  }

  const tripMinutes = ceilMinutes(tripPart.durationSeconds);
  const arrivalAtMs = pickupAtMs + tripPart.durationSeconds * 1000;
  const totalPrice =
    trip.tripType === 'private' ? Number(trip.privatePrice) : trip.pricePerSeat * passengers;

  const option: TaxiOption = {
    tripId: String(trip._id),
    mode,
    tripType: trip.tripType,
    driver: {
      id: String(input.driver.id ?? ''),
      name: input.driver.name || 'Katisha driver',
      ratingAvg: Number(input.driver.ratingAvg ?? 0),
      ratingCount: Number(input.driver.ratingCount ?? 0),
    },
    vehicle: {
      id: String(input.vehicle.id ?? ''),
      make: input.vehicle.make || '',
      modelName: input.vehicle.modelName || '',
      color: input.vehicle.color,
      plateNumber: input.vehicle.plateNumber || '',
      seats: Number(input.vehicle.seats ?? trip.seatsTotal),
      carType: input.vehicle.carType || 'economy',
      photo: input.vehicle.photo,
    },
    trip: {
      originName: trip.route.originName,
      destinationName: trip.route.destinationName,
      departureAt: new Date(trip.departureAt).toISOString(),
      status: trip.status,
    },
    pricePerSeat: trip.pricePerSeat,
    privatePrice: trip.privatePrice,
    totalPrice,
    currency: 'RWF',
    seatsAvailable: trip.seatsAvailable,
    ...(pickupMinutes !== undefined ? { pickupMinutes } : {}),
    pickupAt: new Date(pickupAtMs).toISOString(),
    tripMinutes,
    arrivalAt: new Date(arrivalAtMs).toISOString(),
    detour,
    ...(carLocation ? { carLocation } : {}),
    pickup: { lng: pickup[0], lat: pickup[1] },
    destination: { lng: destination[0], lat: destination[1] },
  };

  return { eligible: true, option };
}

export interface TaxiSearchInput {
  pickup: LngLat;
  destination: LngLat;
  passengers: number;
  /** Omit for a live (ride-now / car-on-the-road) search. */
  scheduledPickupAt?: Date | null;
  now?: Date;
}

export interface TaxiSearchResult {
  mode: TaxiSearchMode;
  options: TaxiOption[];
}

/**
 * Finds bookable trip options for the passenger:
 *  - live mode: shared cars on the road that can pick the passenger up without
 *    passing them and still drop them on the way;
 *  - scheduled mode: trips departing on the chosen Rwanda calendar day.
 */
export async function searchTaxiOptions(input: TaxiSearchInput): Promise<TaxiSearchResult> {
  const settings = await getTaxiSettings();
  const now = input.now ?? new Date();
  const mode: TaxiSearchMode = input.scheduledPickupAt ? 'scheduled' : 'live';
  const passengers = Math.max(1, Math.floor(Number(input.passengers) || 1));

  let trips: any[];
  if (mode === 'live') {
    trips = await TaxiTrip.find({
      tripType: 'shared',
      status: { $in: ['boarding', 'in_progress'] },
      acceptingRequests: true,
      seatsAvailable: { $gte: passengers },
    })
      .populate('driver', 'name')
      .populate('vehicle', 'make modelName color plateNumber seats carType photo status')
      .limit(60);
  } else {
    const { start, end } = rwandaDayRange(input.scheduledPickupAt!);
    const earliest = new Date(Math.max(start.getTime(), now.getTime() - 5 * 60_000));
    trips = await TaxiTrip.find({
      status: 'scheduled',
      seatsAvailable: { $gte: passengers },
      departureAt: { $gte: earliest, $lte: end },
    })
      .populate('driver', 'name')
      .populate('vehicle', 'make modelName color plateNumber seats carType photo status')
      .limit(60);
  }

  if (trips.length === 0) return { mode, options: [] };

  const driverIds = trips.map((t) => t.driver?._id).filter(Boolean);
  const [approvedDrivers, approvedVehicles] = await Promise.all([
    DriverProfile.find({ user: { $in: driverIds }, status: 'approved' }).lean(),
    Vehicle.find({
      _id: { $in: trips.map((t) => t.vehicle?._id).filter(Boolean) },
      status: 'approved',
    })
      .select('_id')
      .lean(),
  ]);
  const driverById = new Map<string, any>(
    approvedDrivers.map((d: any) => [String(d.user), d]),
  );
  const approvedVehicleIds = new Set<string>(approvedVehicles.map((v: any) => String(v._id)));

  // Evaluate eligible trips concurrently: each evaluation needs several road
  // routes, so sequential calls would multiply the search latency.
  const evaluated = await Promise.all(
    trips.map(async (trip) => {
      const driverDoc = trip.driver;
      const vehicleDoc = trip.vehicle;
      if (!driverDoc?._id || !vehicleDoc?._id) return null;
      const profile = driverById.get(String(driverDoc._id));

      const result = await evaluateTrip({
        trip,
        driver: {
          id: String(driverDoc._id),
          name: driverDoc.name,
          ratingAvg: profile?.ratingAvg,
          ratingCount: profile?.ratingCount,
        },
        vehicle: {
          id: String(vehicleDoc._id),
          make: vehicleDoc.make,
          modelName: vehicleDoc.modelName,
          color: vehicleDoc.color,
          plateNumber: vehicleDoc.plateNumber,
          seats: vehicleDoc.seats,
          carType: vehicleDoc.carType,
          photo: vehicleDoc.photo,
        },
        pickup: input.pickup,
        destination: input.destination,
        passengers,
        mode,
        now,
        settings,
        driverApproved: Boolean(profile),
        vehicleApproved: approvedVehicleIds.has(String(vehicleDoc._id)),
        requestedPickupAt: mode === 'scheduled' ? (input.scheduledPickupAt ?? undefined) : undefined,
      });

      return result.eligible && result.option ? result.option : null;
    }),
  );
  const options: TaxiOption[] = evaluated.filter((o): o is TaxiOption => o !== null);

  if (mode === 'live') {
    options.sort(
      (a, b) =>
        (a.pickupMinutes ?? 999) - (b.pickupMinutes ?? 999) ||
        new Date(a.arrivalAt).getTime() - new Date(b.arrivalAt).getTime(),
    );
  } else {
    options.sort(
      (a, b) =>
        new Date(a.pickupAt).getTime() - new Date(b.pickupAt).getTime() ||
        a.totalPrice - b.totalPrice,
    );
  }

  return { mode, options };
}
