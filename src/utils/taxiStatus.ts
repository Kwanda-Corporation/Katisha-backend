/**
 * Taxi booking domain: statuses, allowed transitions and the actor allowed to
 * make each transition.
 *
 * Booking status and payment status are deliberately separate state machines.
 * Every transition helper in `services/TaxiSeatService.ts` enforces these
 * tables and appends an entry ({ status, at, by, byRole, reason }) to the
 * booking's history, so "who changed what and when" is always recorded.
 */

export const TAXI_ACTOR_ROLES = ['passenger', 'driver', 'system', 'admin'] as const;
export type TaxiActorRole = (typeof TAXI_ACTOR_ROLES)[number];

/** A person a booking is with at any moment. */
export const TAXI_PARTY_ROLES = ['passenger', 'driver'] as const;
export type TaxiPartyRole = (typeof TAXI_PARTY_ROLES)[number];

export const TAXI_BOOKING_STATUSES = [
  'pending',
  'confirmed',
  'driver_arrived',
  'passenger_onboard',
  'in_progress',
  'completed',
  'rejected',
  'expired',
  'cancelled',
  'no_show',
] as const;
export type TaxiBookingStatus = (typeof TAXI_BOOKING_STATUSES)[number];

/** The booking still occupies its seats on the trip. */
export const TAXI_ACTIVE_BOOKING_STATUSES: readonly TaxiBookingStatus[] = [
  'pending',
  'confirmed',
  'driver_arrived',
  'passenger_onboard',
  'in_progress',
];

/**
 * Terminal statuses release the held seats back to the trip. `completed` is
 * terminal too, but its seats were consumed by the ride and are never released.
 */
export const TAXI_SEAT_RELEASING_STATUSES: readonly TaxiBookingStatus[] = [
  'rejected',
  'expired',
  'cancelled',
  'no_show',
];

export const TAXI_TERMINAL_BOOKING_STATUSES: readonly TaxiBookingStatus[] = [
  'completed',
  'rejected',
  'expired',
  'cancelled',
  'no_show',
];

/**
 * `from -> allowed next statuses`. A status with an empty list is terminal.
 */
export const TAXI_BOOKING_TRANSITIONS: Record<TaxiBookingStatus, readonly TaxiBookingStatus[]> = {
  pending: ['confirmed', 'rejected', 'expired', 'cancelled'],
  confirmed: ['driver_arrived', 'cancelled', 'no_show'],
  driver_arrived: ['passenger_onboard', 'cancelled', 'no_show'],
  passenger_onboard: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  rejected: [],
  expired: [],
  cancelled: [],
  no_show: [],
};

/**
 * Which actor may move a booking into each status. This is the RBAC table for
 * the booking lifecycle: a passenger can request (pending) and cancel, a
 * driver can accept, progress and close the trip, and the platform (system)
 * expires unanswered requests or confirms a verified payment.
 */
export const TAXI_BOOKING_ACTORS: Record<TaxiBookingStatus, readonly TaxiActorRole[]> = {
  pending: ['passenger'],
  confirmed: ['driver'],
  driver_arrived: ['driver'],
  passenger_onboard: ['driver'],
  in_progress: ['driver'],
  completed: ['driver'],
  rejected: ['driver'],
  expired: ['system'],
  cancelled: ['passenger', 'driver', 'system', 'admin'],
  no_show: ['driver', 'system'],
};

/**
 * Finer per-edge overrides where the target-status list is not precise enough.
 * `cancelled` is reachable from many states, but the passenger can only cancel
 * before boarding — once onboard or moving, only the driver (breakdown), the
 * platform or an admin may cancel.
 */
const TAXI_BOOKING_EDGE_ACTORS: Partial<
  Record<TaxiBookingStatus, Partial<Record<TaxiBookingStatus, readonly TaxiActorRole[]>>>
> = {
  // The platform auto-completes a ride in progress once the driver's shared
  // location reaches the passenger's destination (no manual "done" tap).
  completed: {
    in_progress: ['driver', 'system'],
  },
  cancelled: {
    pending: ['passenger', 'system', 'admin'],
    confirmed: ['passenger', 'driver', 'system', 'admin'],
    driver_arrived: ['passenger', 'driver', 'system', 'admin'],
    passenger_onboard: ['driver', 'system', 'admin'],
    in_progress: ['driver', 'system', 'admin'],
  },
};

export function isTaxiBookingStatus(value: unknown): value is TaxiBookingStatus {
  return typeof value === 'string' && (TAXI_BOOKING_STATUSES as readonly string[]).includes(value);
}

export function isTaxiActiveBookingStatus(status: TaxiBookingStatus): boolean {
  return TAXI_ACTIVE_BOOKING_STATUSES.includes(status);
}

export function isTaxiSeatReleasingStatus(status: TaxiBookingStatus): boolean {
  return TAXI_SEAT_RELEASING_STATUSES.includes(status);
}

export function isTaxiTerminalBookingStatus(status: TaxiBookingStatus): boolean {
  return TAXI_TERMINAL_BOOKING_STATUSES.includes(status);
}

/** True when moving `from -> to` is legal for the booking state machine. */
export function canTransitionBookingStatus(
  from: TaxiBookingStatus,
  to: TaxiBookingStatus,
): boolean {
  return TAXI_BOOKING_TRANSITIONS[from]?.includes(to) ?? false;
}

/** True when `actorRole` is allowed to make the `from -> to` move. */
export function canActorTransitionBooking(
  actorRole: TaxiActorRole,
  from: TaxiBookingStatus,
  to: TaxiBookingStatus,
): boolean {
  if (!canTransitionBookingStatus(from, to)) return false;
  const edgeActors = TAXI_BOOKING_EDGE_ACTORS[to]?.[from];
  if (edgeActors) return edgeActors.includes(actorRole);
  return TAXI_BOOKING_ACTORS[to]?.includes(actorRole) ?? false;
}

/**
 * Statuses from which a booking may be moved into `to` by `actorRole`.
 * Used directly as the `status: { $in: ... }` guard in the atomic transition
 * query, so the state machine is enforced by MongoDB, not only by app code.
 */
export function allowedBookingSourceStatuses(
  to: TaxiBookingStatus,
  actorRole: TaxiActorRole,
): TaxiBookingStatus[] {
  return TAXI_BOOKING_STATUSES.filter((from) => canActorTransitionBooking(actorRole, from, to));
}

/** The next statuses a driver may move the booking into from its current one. */
export function driverBookingActions(status: TaxiBookingStatus): TaxiBookingStatus[] {
  return TAXI_BOOKING_TRANSITIONS[status].filter((to) =>
    TAXI_BOOKING_ACTORS[to].includes('driver'),
  );
}

/* -------------------------------------------------------------------------- */
/*                               Payment status                               */
/* -------------------------------------------------------------------------- */

export const TAXI_PAYMENT_STATUSES = [
  'pending',
  'processing',
  'paid',
  'failed',
  'refund_pending',
  'refunded',
  'partially_refunded',
  'refund_failed',
] as const;
export type TaxiPaymentStatus = (typeof TAXI_PAYMENT_STATUSES)[number];

/**
 * Payment state machine. Note there is NO edge out of `failed`: a failed
 * payment can never become `paid` — a new payment attempt needs a new payment
 * record.
 */
export const TAXI_PAYMENT_TRANSITIONS: Record<
  TaxiPaymentStatus,
  readonly TaxiPaymentStatus[]
> = {
  // `pending -> paid` covers providers that confirm synchronously (and the
  // local development simulation); `pending -> processing` is the async flow.
  pending: ['processing', 'paid', 'failed'],
  processing: ['paid', 'failed'],
  paid: ['refund_pending'],
  failed: [],
  refund_pending: ['refunded', 'partially_refunded', 'refund_failed'],
  refund_failed: ['refund_pending'],
  refunded: [],
  partially_refunded: [],
};

/** Payment statuses in which the passenger's money was actually received. */
export const TAXI_PAYMENT_RECEIVED_STATUSES: readonly TaxiPaymentStatus[] = [
  'paid',
  'refund_pending',
  'refunded',
  'partially_refunded',
  'refund_failed',
];

export function isTaxiPaymentStatus(value: unknown): value is TaxiPaymentStatus {
  return (
    typeof value === 'string' && (TAXI_PAYMENT_STATUSES as readonly string[]).includes(value)
  );
}

export function canTransitionPaymentStatus(
  from: TaxiPaymentStatus,
  to: TaxiPaymentStatus,
): boolean {
  return TAXI_PAYMENT_TRANSITIONS[from]?.includes(to) ?? false;
}

/** True only when the provider-confirmed money was actually received. */
export function wasPaymentReceived(status: TaxiPaymentStatus): boolean {
  return TAXI_PAYMENT_RECEIVED_STATUSES.includes(status);
}

/** Statuses from which an atomic guarded update may move into `to`. */
export function allowedPaymentSourceStatuses(to: TaxiPaymentStatus): TaxiPaymentStatus[] {
  return TAXI_PAYMENT_STATUSES.filter((from) => canTransitionPaymentStatus(from, to));
}

/** True when the booking has been paid and no refund is in progress/done. */
export function isActivelyPaid(status: TaxiPaymentStatus): boolean {
  return status === 'paid' || status === 'refund_failed';
}

/* -------------------------------------------------------------------------- */
/*                                  Trip status                               */
/* -------------------------------------------------------------------------- */

export const TAXI_TRIP_STATUSES = [
  'scheduled',
  'boarding',
  'in_progress',
  'completed',
  'cancelled',
] as const;
export type TaxiTripStatus = (typeof TAXI_TRIP_STATUSES)[number];

export const TAXI_TRIP_TYPE_VALUES = ['shared', 'private'] as const;
export type TaxiTripType = (typeof TAXI_TRIP_TYPE_VALUES)[number];

/** A trip is live (car on the road) only in these statuses. */
export const TAXI_LIVE_TRIP_STATUSES: readonly TaxiTripStatus[] = ['boarding', 'in_progress'];

export function isTaxiTripStatus(value: unknown): value is TaxiTripStatus {
  return typeof value === 'string' && (TAXI_TRIP_STATUSES as readonly string[]).includes(value);
}

export function isTaxiTripType(value: unknown): value is TaxiTripType {
  return typeof value === 'string' && (TAXI_TRIP_TYPE_VALUES as readonly string[]).includes(value);
}

/* -------------------------------------------------------------------------- */
/*                         Driver / vehicle approval                          */
/* -------------------------------------------------------------------------- */

export const DRIVER_APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'suspended',
] as const;
export type DriverApprovalStatus = (typeof DRIVER_APPROVAL_STATUSES)[number];

export const VEHICLE_STATUSES = ['pending', 'approved', 'rejected', 'inactive'] as const;
export type VehicleStatus = (typeof VEHICLE_STATUSES)[number];

export const VEHICLE_OWNER_TYPES = ['driver', 'company'] as const;
export type VehicleOwnerType = (typeof VEHICLE_OWNER_TYPES)[number];

export const CAR_TYPES = ['economy', 'comfort', 'xl', 'van'] as const;
export type CarType = (typeof CAR_TYPES)[number];

/** Driver application review transitions (admin driven). */
export const DRIVER_APPROVAL_TRANSITIONS: Record<
  DriverApprovalStatus,
  readonly DriverApprovalStatus[]
> = {
  pending: ['approved', 'rejected'],
  approved: ['suspended', 'rejected'],
  rejected: ['pending'], // re-apply after fixing documents
  suspended: ['approved', 'rejected'],
};

export function canTransitionDriverApproval(
  from: DriverApprovalStatus,
  to: DriverApprovalStatus,
): boolean {
  return DRIVER_APPROVAL_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Admin review transitions for a vehicle's approval status. */
export const VEHICLE_STATUS_TRANSITIONS: Record<VehicleStatus, readonly VehicleStatus[]> = {
  pending: ['approved', 'rejected'],
  approved: ['inactive', 'rejected'],
  rejected: ['pending', 'approved'],
  inactive: ['approved', 'rejected'],
};

export function canTransitionVehicleStatus(from: VehicleStatus, to: VehicleStatus): boolean {
  return VEHICLE_STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}
