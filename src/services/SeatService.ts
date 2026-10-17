import mongoose from 'mongoose';
import Trip, { ITrip } from '../models/Trip';
import BusLayout, { IBusLayout } from '../models/BusLayout';
import SeatAllocation, { SeatAllocationStatus, ISeatAllocation } from '../models/SeatAllocation';
import Route from '../models/Route';
import Agency from '../models/Agency';
import AuditLog from '../models/AuditLog';
import SystemSetting from '../models/SystemSetting';
import {
  SeatLayoutJSON,
  SeatStatus,
  SeatStatusRow,
  buildSeatLayout,
  seatLabelsOf,
  validateSeatLayout,
} from '../utils/seatLayout';
import { withTransaction } from '../utils/mongoTransaction';
import { emitSeatUpdate } from './SocketService';

/** Default cap on seats a single passenger may book. Overridable per-deploy. */
export const DEFAULT_MAX_SEATS_PER_BOOKING = 5;
/** How long a checkout may hold seats before they are auto-released. */
export const DEFAULT_HOLD_MINUTES = 5;

export const SYSTEM_LAYOUT_PRESETS: {
  name: string;
  config: Parameters<typeof buildSeatLayout>[0];
  description: string;
}[] = [
  {
    name: '45-seater 2x2 (back row 5)',
    description: 'Standard intercity coach: 40 seats in 2x2 rows plus a 5-seat back row.',
    config: { leftSeats: 2, rightSeats: 2, rows: 10, backRow: 5 },
  },
  {
    name: '30-seater 2x1',
    description: 'Coaster-style 2x1 with a center aisle.',
    config: { leftSeats: 2, rightSeats: 1, rows: 10 },
  },
  {
    name: '44-seater 2x2',
    description: '11 rows of 2x2 with a center aisle.',
    config: { leftSeats: 2, rightSeats: 2, rows: 11 },
  },
];

/** Thrown for expected, client-visible failures (400/404). */
export class SeatError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'SeatError';
    this.status = status;
  }
}

/** Thrown when one or more seats are already taken — maps to HTTP 409. */
export class SeatConflictError extends Error {
  status = 409;
  seats: string[];
  constructor(seats: string[]) {
    super(`Seats already taken: ${seats.join(', ')}`);
    this.name = 'SeatConflictError';
    this.seats = seats;
  }
}

function isDuplicateKeyError(err: any): boolean {
  return err?.code === 11000 || err?.code === 11001 || err?.writeErrors?.some((e: any) => e.code === 11000);
}

function uniq(list: string[]): string[] {
  return Array.from(new Set(list.map((s) => String(s).trim()).filter(Boolean)));
}

/** Midnight UTC — matches how `travelDate` is stored on legacy Bookings. */
export function normalizeTravelDate(input: string | Date): Date {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) throw new SeatError('Invalid travelDate');
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export async function getMaxSeatsPerBooking(): Promise<number> {
  try {
    const setting = await SystemSetting.findOne({ key: 'max_seats_per_booking' });
    const value = Number(setting?.value);
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_SEATS_PER_BOOKING;
  } catch {
    return DEFAULT_MAX_SEATS_PER_BOOKING;
  }
}

/**
 * Idempotently create the global system layout templates. Safe to call on every
 * boot / first use — it only inserts a template that does not yet exist.
 */
export async function ensureSystemLayouts(): Promise<void> {
  for (const preset of SYSTEM_LAYOUT_PRESETS) {
    const exists = await BusLayout.findOne({ isSystem: true, name: preset.name });
    if (!exists) {
      const layout = buildSeatLayout(preset.config);
      await BusLayout.create({
        name: preset.name,
        description: preset.description,
        agency: undefined,
        totalSeats: seatLabelsOf(layout).length,
        rows: layout.rows,
        config: {
          leftSeats: preset.config.leftSeats,
          rightSeats: preset.config.rightSeats,
          rowCount: preset.config.rows,
          backRow: preset.config.backRow || 0,
          labelPrefix: preset.config.labelPrefix,
          doorAfterRow: preset.config.doorAfterRow,
        },
        isActive: true,
        isSystem: true,
      });
    }
  }
}

/** The layout a new trip should use: the agency's own, else a system preset. */
export async function getDefaultLayout(agencyId?: string): Promise<IBusLayout> {
  await ensureSystemLayouts();
  if (agencyId) {
    const agencyLayout = await BusLayout.findOne({ agency: agencyId, isActive: true }).sort({ createdAt: -1 });
    if (agencyLayout) return agencyLayout;
  }
  const systemLayout = await BusLayout.findOne({ isSystem: true, isActive: true }).sort({ createdAt: 1 });
  if (!systemLayout) throw new SeatError('No bus layout template available', 500);
  return systemLayout;
}

export interface ResolvedTrip {
  trip: ITrip;
  layout: IBusLayout;
  created: boolean;
}

/**
 * Find or create the trip for a (agency, route, date, time) tuple. Used by the
 * passenger flow so it can obtain a `tripId` without any data migration.
 * The unique index makes the create idempotent under concurrent requests.
 */
export async function resolveTrip(params: {
  agencyId: string;
  routeId: string;
  travelDate: string | Date;
  travelTime: string;
  price?: number;
  busLayoutId?: string;
  createdBy?: string;
}): Promise<ResolvedTrip> {
  const travelDate = normalizeTravelDate(params.travelDate);
  const route = await Route.findById(params.routeId);
  if (!route) throw new SeatError('Route not found', 404);
  const agencyId = params.agencyId || String(route.agency);
  const agency = await Agency.findById(agencyId);
  if (!agency) throw new SeatError('Agency not found', 404);
  if (String(route.agency) !== String(agency._id)) {
    throw new SeatError('Route does not belong to this agency');
  }

  const existing = await Trip.findOne({
    agency: agency._id,
    route: route._id,
    travelDate,
    travelTime: params.travelTime,
  });
  if (existing) {
    const layout = await BusLayout.findById(existing.busLayout);
    if (!layout) throw new SeatError('Trip layout missing', 500);
    return { trip: existing, layout, created: false };
  }

  const layout = params.busLayoutId
    ? await requireLayout(params.busLayoutId)
    : await getDefaultLayout(String(agency._id));

  try {
    const trip = await Trip.create({
      agency: agency._id,
      route: route._id,
      travelDate,
      travelTime: params.travelTime,
      price: params.price ?? route.price,
      busLayout: layout._id,
      totalSeats: layout.totalSeats,
      createdBy: params.createdBy,
    });
    return { trip, layout, created: true };
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const trip = await Trip.findOne({
        agency: agency._id,
        route: route._id,
        travelDate,
        travelTime: params.travelTime,
      });
      if (trip) {
        const found = await BusLayout.findById(trip.busLayout);
        if (found) return { trip, layout: found, created: false };
      }
    }
    throw err;
  }
}

async function requireLayout(layoutId: string): Promise<IBusLayout> {
  if (!mongoose.isValidObjectId(layoutId)) throw new SeatError('Invalid layout id');
  const layout = await BusLayout.findById(layoutId);
  if (!layout) throw new SeatError('Bus layout not found', 404);
  return layout;
}

async function loadTripContext(tripId: string): Promise<{ trip: ITrip; layout: IBusLayout }> {
  if (!mongoose.isValidObjectId(tripId)) throw new SeatError('Invalid trip id');
  const trip = await Trip.findById(tripId);
  if (!trip) throw new SeatError('Trip not found', 404);
  const layout = await BusLayout.findById(trip.busLayout);
  if (!layout) throw new SeatError('Trip layout missing', 500);
  return { trip, layout };
}

/** True when the actor (an admin) may manage the given trip. */
export function canManageTrip(
  user: { role: string; roles?: string[]; agency?: string } | undefined,
  trip: { agency: mongoose.Types.ObjectId | string },
): boolean {
  if (!user) return false;
  const roles = Array.isArray(user.roles) && user.roles.length ? user.roles : [user.role];
  if (roles.includes('system_admin')) return true;
  const isAgencyAdmin = roles.includes('agency_admin');
  return isAgencyAdmin && !!user.agency && String(user.agency) === String(trip.agency);
}

export interface SeatMapResult {
  trip: {
    id: string;
    agency: { id: string; name: string; logo?: string };
    route: { id: string; origin: string; destination: string; via?: string };
    travelDate: Date;
    travelTime: string;
    price: number;
    currency: string;
    totalSeats: number;
    seatVersion: number;
  };
  layout: { rows: SeatStatusRow[] };
  summary: { total: number; available: number; taken: number; blocked: number };
  maxPerBooking: number;
}

/**
 * Build the full seat map for a trip: the stored geometry plus the live status
 * of every seat. `clientId` lets a caller's own checkout holds read back as
 * theirs; `includePassenger` adds admin-only passenger metadata.
 */
export async function buildSeatMap(
  tripId: string,
  opts: { clientId?: string; includePassenger?: boolean } = {},
): Promise<SeatMapResult> {
  const { trip, layout } = await loadTripContext(tripId);
  const [route, agency, allocations, maxPerBooking] = await Promise.all([
    Route.findById(trip.route).select('origin destination via'),
    Agency.findById(trip.agency).select('name logo'),
    SeatAllocation.find({ trip: trip._id }),
    getMaxSeatsPerBooking(),
  ]);

  const now = Date.now();
  const byLabel = new Map<string, ISeatAllocation>();
  for (const a of allocations) {
    // An expired hold is effectively available again.
    if (a.status === 'held' && a.holdExpiresAt && a.holdExpiresAt.getTime() < now) continue;
    byLabel.set(a.seatNumber, a);
  }

  let available = 0;
  let taken = 0;
  let blocked = 0;

  const rows: SeatStatusRow[] = layout.rows.map((row) => ({
    y: row.y,
    cells: row.cells.map((cell) => {
      if (cell.type !== 'seat' || !cell.label) return { type: cell.type };
      const a = byLabel.get(cell.label);
      if (!a) {
        available++;
        return { type: 'seat', label: cell.label, status: 'available' as SeatStatus };
      }
      if (a.status === 'blocked') blocked++;
      else taken++;
      const heldByMe = a.status === 'held' && !!opts.clientId && a.heldBy === opts.clientId;
      const cellOut: SeatStatusRow['cells'][number] = {
        type: 'seat',
        label: cell.label,
        status: a.status as SeatStatus,
        heldByMe: heldByMe || undefined,
      };
      if (opts.includePassenger) {
        cellOut.passengerName = a.passengerName;
        cellOut.passengerPhone = a.passengerPhone;
        cellOut.note = a.note;
        cellOut.paymentMethod = a.paymentMethod;
      }
      return cellOut;
    }),
  }));

  return {
    trip: {
      id: String(trip._id),
      agency: { id: String(agency?._id), name: agency?.name || '', logo: agency?.logo },
      route: {
        id: String(route?._id),
        origin: route?.origin || '',
        destination: route?.destination || '',
        via: route?.via,
      },
      travelDate: trip.travelDate,
      travelTime: trip.travelTime,
      price: trip.price,
      currency: 'RWF',
      totalSeats: trip.totalSeats,
      seatVersion: trip.seatVersion,
    },
    layout: { rows },
    summary: { total: trip.totalSeats, available, taken, blocked },
    maxPerBooking,
  };
}

async function bumpVersion(tripId: string): Promise<number> {
  const updated = await Trip.findByIdAndUpdate(tripId, { $inc: { seatVersion: 1 } }, { new: true });
  return updated?.seatVersion ?? 0;
}

async function broadcastChange(
  tripId: string,
  changed: { seatNumber: string; status: string; heldBy?: string }[],
): Promise<void> {
  const version = await bumpVersion(tripId);
  emitSeatUpdate({ tripId, version, seats: changed });
}

async function audit(params: {
  action: string;
  tripId: string;
  actor?: string;
  seats: string[];
  before?: any;
  after?: any;
  note?: string;
}): Promise<void> {
  try {
    await AuditLog.create({
      action: params.action,
      entityType: 'SeatAllocation',
      entityId: params.tripId,
      actor: params.actor,
      subject: params.seats.join(', '),
      before: params.before,
      after: params.after,
    });
  } catch {
    // Auditing must never block the business action.
  }
}

async function assertSeatsInLayout(layout: IBusLayout, seats: string[]): Promise<void> {
  const valid = new Set(seatLabelsOf({ rows: layout.rows } as SeatLayoutJSON));
  const unknown = seats.filter((s) => !valid.has(s));
  if (unknown.length) throw new SeatError(`Unknown seat(s) for this layout: ${unknown.join(', ')}`);
}

export interface ReserveResult {
  seats: string[];
  expiresAt?: Date;
}

/**
 * Atomically reserve seats for a checkout. Integrity comes from the unique
 * `(trip, seatNumber)` index: a lost race surfaces as a duplicate-key error and
 * is reported as a 409 with the already-taken seat numbers. Seats already held
 * by the same `heldBy` session are extended rather than rejected (idempotent).
 */
export async function reserveSeats(input: {
  tripId: string;
  seatNumbers: string[];
  status: Extract<SeatAllocationStatus, 'held' | 'booked_online'>;
  bookingId?: string;
  heldBy?: string;
  ttlMinutes?: number;
  passengerName?: string;
  passengerPhone?: string;
  note?: string;
  paymentMethod?: ISeatAllocation['paymentMethod'];
  actor?: string;
}): Promise<ReserveResult> {
  const seats = uniq(input.seatNumbers);
  if (seats.length === 0) throw new SeatError('At least one seat is required');
  const { trip, layout } = await loadTripContext(input.tripId);
  await assertSeatsInLayout(layout, seats);

  const existing = await SeatAllocation.find({ trip: trip._id, seatNumber: { $in: seats } });
  const now = Date.now();
  const conflicts: string[] = [];
  const ownedHolds: ISeatAllocation[] = [];
  for (const a of existing) {
    const sameOwner = a.status === 'held' && !!input.heldBy && a.heldBy === input.heldBy;
    const stale = a.status === 'held' && a.holdExpiresAt && a.holdExpiresAt.getTime() < now;
    if (sameOwner || stale) {
      ownedHolds.push(a);
    } else {
      conflicts.push(a.seatNumber);
    }
  }
  if (conflicts.length) throw new SeatConflictError(conflicts);

  const toCreate = seats.filter((s) => !ownedHolds.some((o) => o.seatNumber === s));
  const ttl = input.ttlMinutes ?? (input.status === 'held' ? DEFAULT_HOLD_MINUTES : 0);
  const expiresAt = ttl > 0 ? new Date(Date.now() + ttl * 60000) : undefined;

  const createdIds: mongoose.Types.ObjectId[] = [];
  try {
    await withTransaction(async (session) => {
      for (const seat of toCreate) {
        const [doc] = await SeatAllocation.create(
          [
            {
              trip: trip._id,
              seatNumber: seat,
              status: input.status,
              booking: input.bookingId,
              heldBy: input.status === 'held' ? input.heldBy : undefined,
              holdExpiresAt: expiresAt,
              passengerName: input.passengerName,
              passengerPhone: input.passengerPhone,
              note: input.note,
              paymentMethod: input.paymentMethod,
              createdBy: input.actor,
              updatedBy: input.actor,
            },
          ],
          session ? { session } : {},
        );
        createdIds.push(doc._id);
      }
      if (ownedHolds.length) {
        await SeatAllocation.updateMany(
          { _id: { $in: ownedHolds.map((o) => o._id) } },
          {
            $set: {
              status: input.status,
              booking: input.bookingId,
              holdExpiresAt: expiresAt,
              updatedBy: input.actor,
            },
          },
          session ? { session } : {},
        );
      }
    });
  } catch (err) {
    // No transaction (standalone Mongo): undo the partial inserts so no seat is
    // left stranded by a mid-batch conflict.
    if (createdIds.length) {
      await SeatAllocation.deleteMany({ _id: { $in: createdIds } }).catch(() => {});
    }
    if (isDuplicateKeyError(err)) {
      const nowAlloc = await SeatAllocation.find({ trip: trip._id, seatNumber: { $in: seats } });
      throw new SeatConflictError(nowAlloc.map((a) => a.seatNumber));
    }
    throw err;
  }

  await broadcastChange(
    input.tripId,
    seats.map((s) => ({ seatNumber: s, status: input.status, heldBy: input.heldBy })),
  );
  await audit({
    action: 'seat.reserve',
    tripId: input.tripId,
    actor: input.actor,
    seats,
    after: { status: input.status, expiresAt },
  });

  return { seats, expiresAt };
}

/**
 * Attach a booking id to seats that were reserved as `booked_online` before the
 * booking document existed. Used by the online checkout so a lost race can be
 * reported before anything is persisted.
 */
export async function linkSeatsToBooking(input: {
  tripId: string;
  seatNumbers: string[];
  bookingId: string;
}): Promise<void> {
  const seats = uniq(input.seatNumbers);
  if (!seats.length) return;
  await SeatAllocation.updateMany(
    { trip: input.tripId, seatNumber: { $in: seats } },
    { $set: { booking: input.bookingId } },
  );
}

/** Convert a session's holds into permanent online bookings. */
export async function confirmHolds(input: {
  tripId: string;
  seatNumbers: string[];
  bookingId: string;
  heldBy?: string;
  actor?: string;
}): Promise<void> {
  const seats = uniq(input.seatNumbers);
  if (!seats.length) return;
  const filter: any = { trip: input.tripId, seatNumber: { $in: seats }, status: 'held' };
  if (input.heldBy) filter.heldBy = input.heldBy;
  await SeatAllocation.updateMany(filter, {
    $set: { status: 'booked_online', booking: input.bookingId, holdExpiresAt: null, updatedBy: input.actor },
  });
  await broadcastChange(
    input.tripId,
    seats.map((s) => ({ seatNumber: s, status: 'booked_online' })),
  );
  await audit({ action: 'seat.confirm', tripId: input.tripId, actor: input.actor, seats, after: { status: 'booked_online', bookingId: input.bookingId } });
}

/**
 * Release seats back to available. Deletes the allocation rows (an absent row
 * means available). `onlyOwnedBy` restricts a passenger to releasing their own
 * holds.
 */
export async function releaseSeats(input: {
  tripId: string;
  seatNumbers: string[];
  actor?: string;
  reason?: string;
  onlyOwnedBy?: string;
}): Promise<{ released: string[] }> {
  const seats = uniq(input.seatNumbers);
  if (!seats.length) throw new SeatError('At least one seat is required');
  const { trip } = await loadTripContext(input.tripId);

  const filter: any = { trip: trip._id, seatNumber: { $in: seats } };
  if (input.onlyOwnedBy) {
    filter.status = 'held';
    filter.heldBy = input.onlyOwnedBy;
  }
  const before = await SeatAllocation.find(filter);
  const released = before.map((a) => a.seatNumber);
  if (released.length) {
    await SeatAllocation.deleteMany({ _id: { $in: before.map((a) => a._id) } });
    await broadcastChange(
      input.tripId,
      released.map((s) => ({ seatNumber: s, status: 'available' })),
    );
    await audit({
      action: 'seat.release',
      tripId: input.tripId,
      actor: input.actor,
      seats: released,
      before: before.map((a) => ({ seat: a.seatNumber, status: a.status })),
      note: input.reason,
    });
  }
  return { released };
}

/** Mark one or many seats as taken at the station (manual booking). */
export async function markSeatsTaken(input: {
  tripId: string;
  seatNumbers: string[];
  passengerName: string;
  passengerPhone: string;
  note?: string;
  paymentMethod?: ISeatAllocation['paymentMethod'];
  actor?: string;
}): Promise<{ marked: string[] }> {
  const seats = uniq(input.seatNumbers);
  if (!seats.length) throw new SeatError('At least one seat is required');
  if (!input.passengerName?.trim()) throw new SeatError('Passenger name is required');
  if (!input.passengerPhone?.trim()) throw new SeatError('Passenger phone is required');
  const { trip, layout } = await loadTripContext(input.tripId);
  await assertSeatsInLayout(layout, seats);

  const existing = await SeatAllocation.find({ trip: trip._id, seatNumber: { $in: seats } });
  const now = Date.now();
  const conflicts = existing.filter(
    (a) => a.status === 'blocked' || (a.status !== 'booked_manual' && !(a.status === 'held' && (!a.holdExpiresAt || a.holdExpiresAt.getTime() < now))),
  );
  if (conflicts.length) throw new SeatConflictError(conflicts.map((a) => a.seatNumber));

  const marked: string[] = [];
  await withTransaction(async (session) => {
    for (const seat of seats) {
      const prefix = session ? { session } : {};
      await SeatAllocation.findOneAndUpdate(
        { trip: trip._id, seatNumber: seat },
        {
          $set: {
            status: 'booked_manual',
            passengerName: input.passengerName,
            passengerPhone: input.passengerPhone,
            note: input.note,
            paymentMethod: input.paymentMethod || 'cash',
            holdExpiresAt: null,
            heldBy: null,
            updatedBy: input.actor,
          },
          $setOnInsert: { trip: trip._id, seatNumber: seat, createdBy: input.actor },
        },
        { upsert: true, new: true, ...prefix },
      );
      marked.push(seat);
    }
  });

  await broadcastChange(input.tripId, marked.map((s) => ({ seatNumber: s, status: 'booked_manual' })));
  await audit({ action: 'seat.mark_taken', tripId: input.tripId, actor: input.actor, seats: marked, after: { status: 'booked_manual', passengerName: input.passengerName, passengerPhone: input.passengerPhone } });
  return { marked };
}

/** Block seats (broken seat, staff reserve) without attaching a booking. */
export async function blockSeats(input: {
  tripId: string;
  seatNumbers: string[];
  note?: string;
  actor?: string;
}): Promise<{ blocked: string[] }> {
  const seats = uniq(input.seatNumbers);
  if (!seats.length) throw new SeatError('At least one seat is required');
  const { trip, layout } = await loadTripContext(input.tripId);
  await assertSeatsInLayout(layout, seats);

  const existing = await SeatAllocation.find({ trip: trip._id, seatNumber: { $in: seats } });
  const conflicts = existing.filter((a) => a.status === 'booked_online' || a.status === 'booked_manual');
  if (conflicts.length) throw new SeatConflictError(conflicts.map((a) => a.seatNumber));

  const blocked: string[] = [];
  await withTransaction(async (session) => {
    for (const seat of seats) {
      const prefix = session ? { session } : {};
      await SeatAllocation.findOneAndUpdate(
        { trip: trip._id, seatNumber: seat },
        {
          $set: { status: 'blocked', note: input.note, holdExpiresAt: null, heldBy: null, updatedBy: input.actor },
          $setOnInsert: { trip: trip._id, seatNumber: seat, createdBy: input.actor },
        },
        { upsert: true, new: true, ...prefix },
      );
      blocked.push(seat);
    }
  });

  await broadcastChange(input.tripId, blocked.map((s) => ({ seatNumber: s, status: 'blocked' })));
  await audit({ action: 'seat.block', tripId: input.tripId, actor: input.actor, seats: blocked, after: { status: 'blocked', note: input.note } });
  return { blocked };
}

/**
 * Change the layout (and therefore the seat count) of a trip without ever
 * destroying a booking. Every seat that is currently occupied must still exist
 * in the new layout; otherwise the change is refused with the offending seats.
 */
export async function changeTripLayout(input: {
  tripId: string;
  layoutId?: string;
  layout?: unknown;
  config?: Parameters<typeof buildSeatLayout>[0];
  actor?: string;
}): Promise<{ layoutId: string; totalSeats: number }> {
  const { trip } = await loadTripContext(input.tripId);

  let nextLayout: SeatLayoutJSON;
  let nextLayoutId: string | undefined;

  if (input.layoutId) {
    const template = await requireLayout(input.layoutId);
    nextLayout = { rows: template.rows };
    nextLayoutId = String(template._id);
  } else if (input.layout) {
    const validation = validateSeatLayout(input.layout);
    if (!validation.ok || !validation.layout) throw new SeatError(validation.error || 'Invalid layout');
    nextLayout = validation.layout;
  } else if (input.config) {
    nextLayout = buildSeatLayout(input.config);
  } else {
    throw new SeatError('Provide layoutId, layout, or config');
  }

  const newLabels = new Set(seatLabelsOf(nextLayout));
  const allocations = await SeatAllocation.find({ trip: trip._id });
  const now = Date.now();
  const lostSeats = allocations
    .filter((a) => !(a.status === 'held' && a.holdExpiresAt && a.holdExpiresAt.getTime() < now))
    .map((a) => a.seatNumber)
    .filter((label) => !newLabels.has(label));

  if (lostSeats.length) {
    throw new SeatConflictError(lostSeats);
  }

  // Persist an inline layout as a new agency template so it is reusable, then
  // point the trip at it. A template reference is used directly.
  if (!nextLayoutId) {
    const created = await BusLayout.create({
      name: `${(await Agency.findById(trip.agency))?.name || 'Agency'} trip layout`,
      agency: trip.agency,
      totalSeats: newLabels.size,
      rows: nextLayout.rows,
      isActive: true,
      createdBy: input.actor,
    });
    nextLayoutId = String(created._id);
  }

  trip.busLayout = new mongoose.Types.ObjectId(nextLayoutId);
  trip.totalSeats = newLabels.size;
  trip.seatVersion += 1;
  await trip.save();

  emitSeatUpdate({ tripId: input.tripId, version: trip.seatVersion, seats: [] });
  await audit({ action: 'trip.layout_change', tripId: input.tripId, actor: input.actor, seats: [...newLabels], after: { layoutId: nextLayoutId, totalSeats: newLabels.size } });

  return { layoutId: nextLayoutId, totalSeats: newLabels.size };
}

/** Delete allocations whose hold has expired, returning the affected trips. */
export async function sweepExpiredHolds(): Promise<{ tripId: string; seats: string[] }[]> {
  const now = new Date();
  const expired = await SeatAllocation.find({ status: 'held', holdExpiresAt: { $lt: now } });
  if (!expired.length) return [];
  const byTrip = new Map<string, string[]>();
  for (const a of expired) {
    const key = String(a.trip);
    if (!byTrip.has(key)) byTrip.set(key, []);
    byTrip.get(key)!.push(a.seatNumber);
  }
  await SeatAllocation.deleteMany({ _id: { $in: expired.map((a) => a._id) } });
  const results: { tripId: string; seats: string[] }[] = [];
  for (const [tripId, seats] of byTrip) {
    await broadcastChange(tripId, seats.map((s) => ({ seatNumber: s, status: 'available' })));
    results.push({ tripId, seats });
  }
  return results;
}
