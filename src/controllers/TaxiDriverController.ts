import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import TaxiTrip, { ITripStop } from '../models/TaxiTrip';
import TaxiBooking from '../models/TaxiBooking';
import User from '../models/User';
import { normalizeRwPhone } from '../utils/phone';
import { effectiveRoles } from '../utils/authUser';
import { toGeoPoint } from '../utils/taxiGeoInput';
import { GeoPoint } from '../models/taxiGeo';
import {
  CAR_TYPES,
  CarType,
  isTaxiTripStatus,
  isTaxiTripType,
  TaxiTripType,
} from '../utils/taxiStatus';
import { isTaxiDocumentUrl, taxiDocumentUrl } from '../middlewares/uploadTaxiDocs';
import {
  getDrivingRoute,
  RoutingUnavailableError,
} from '../services/RoutingService';
import { getTaxiSettings } from '../services/TaxiSettingsService';

function parseDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

function integerInRange(value: unknown, min: number, max: number): number | null {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/* -------------------------------------------------------------------------- */
/*                             Documents & profile                           */
/* -------------------------------------------------------------------------- */

/** POST /api/taxi/driver/documents — upload one licence/ID/vehicle document. */
export async function uploadDriverDocument(req: AuthRequest, res: Response) {
  if (!req.file) {
    return sendError(res, 'Document file is required in the "file" field');
  }
  return sendSuccess(
    res,
    { url: taxiDocumentUrl(req.file.filename), filename: req.file.filename },
    'Document uploaded',
    201,
  );
}

/**
 * POST /api/taxi/driver/apply — submit (or re-submit) the driver application.
 *
 * Any signed-in passenger account can apply. On submission the account gains
 * the additive `driver` role; being allowed to publish trips still requires
 * the DriverProfile to be `approved` by an admin.
 */
export async function applyAsDriver(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const user = await User.findById(userId);
    if (!user || !user.isActive) return sendError(res, 'Account not found', 404);

    const existing = await DriverProfile.findOne({ user: user._id });
    if (existing && existing.status === 'approved') {
      return sendError(res, 'Your driver account is already approved', 409);
    }
    if (existing && existing.status === 'suspended') {
      return sendError(res, 'Your driver account is suspended. Contact support.', 403);
    }

    const b = req.body ?? {};
    const licenseNumber = String(b.licenseNumber ?? '').trim();
    const nationalIdNumber = String(b.nationalIdNumber ?? '').trim();
    const { licenseDoc, nationalIdDoc, selfieDoc } = b;

    if (!licenseNumber || !nationalIdNumber) {
      return sendError(res, 'Licence number and national ID number are required');
    }
    if (!isTaxiDocumentUrl(licenseDoc) || !isTaxiDocumentUrl(nationalIdDoc)) {
      return sendError(
        res,
        'Upload the driving licence and national ID documents before submitting',
      );
    }
    if (selfieDoc !== undefined && selfieDoc !== null && selfieDoc !== '' && !isTaxiDocumentUrl(selfieDoc)) {
      return sendError(res, 'Invalid selfie document URL');
    }

    let licenseExpiry: Date | null = null;
    if (b.licenseExpiry) {
      licenseExpiry = parseDate(b.licenseExpiry);
      if (!licenseExpiry) return sendError(res, 'Invalid licence expiry date');
      if (licenseExpiry.getTime() < Date.now()) {
        return sendError(res, 'The driving licence has expired');
      }
    }

    const payoutPhone = String(b.payoutPhone ?? user.phone ?? '').trim() || user.phone || '';

    const profile = existing ?? new DriverProfile({ user: user._id });
    profile.status = 'pending';
    profile.licenseNumber = licenseNumber;
    profile.nationalIdNumber = nationalIdNumber;
    profile.licenseDoc = licenseDoc;
    profile.nationalIdDoc = nationalIdDoc;
    profile.selfieDoc = selfieDoc || undefined;
    profile.licenseExpiry = licenseExpiry ?? undefined;
    profile.payoutPhone = payoutPhone;
    profile.payoutMethod = b.payoutMethod === 'airtel' ? 'airtel' : 'mom';
    profile.submittedAt = new Date();
    profile.reviewedBy = undefined;
    profile.reviewedAt = undefined;
    profile.reviewNote = undefined;
    profile.rejectionReason = undefined;
    await profile.save();

    // Additive role grant: keeps the passenger role and any existing roles.
    const roles = effectiveRoles(user);
    if (!roles.includes('driver')) {
      user.roles = [...roles, 'driver'] as typeof user.roles;
      if (!user.role) user.role = 'driver';
      await user.save();
    }

    return sendSuccess(
      res,
      {
        profile,
        user: {
          id: user._id,
          name: user.name,
          phone: user.phone,
          role: user.role,
          roles: effectiveRoles(user),
        },
      },
      existing ? 'Driver application updated' : 'Driver application submitted',
      existing ? 200 : 201,
    );
  } catch (error: any) {
    return sendError(res, error.message || 'Could not submit driver application', 500);
  }
}

/** Driver-facing stats shown on the profile screen (from real trip data). */
async function computeDriverStats(userId: string, profile: any) {
  const [accepted, rejected, expired, completed] = await Promise.all([
    TaxiBooking.countDocuments({ driver: userId, 'timeline.acceptedAt': { $exists: true, $ne: null } }),
    TaxiBooking.countDocuments({ driver: userId, status: 'rejected' }),
    TaxiBooking.countDocuments({ driver: userId, status: 'expired' }),
    TaxiBooking.countDocuments({ driver: userId, status: 'completed' }),
  ]);
  const answered = accepted + rejected + expired;
  const acceptanceRatePct = answered > 0 ? Math.round((accepted / answered) * 100) : null;
  const since = new Date(profile?.reviewedAt ?? profile?.submittedAt ?? profile?.createdAt ?? Date.now());
  const now = new Date();
  const monthsDriving = Math.max(
    0,
    (now.getFullYear() - since.getFullYear()) * 12 + (now.getMonth() - since.getMonth()),
  );
  return {
    tripsCompleted: completed || Number(profile?.tripsCompleted ?? 0),
    acceptanceRatePct,
    acceptedRequests: accepted,
    declinedOrExpired: rejected + expired,
    monthsDriving,
    ratingAvg: Number(profile?.ratingAvg ?? 0),
    ratingCount: Number(profile?.ratingCount ?? 0),
    isOnline: Boolean(profile?.isOnline),
  };
}

function publicUser(user: any) {
  return {
    id: String(user._id),
    name: user.name,
    username: user.username,
    phone: user.phone,
    email: user.email,
    role: user.role,
    roles: user.roles,
    language: user.language,
  };
}

/** GET /api/taxi/driver/profile — own application status, stats and vehicles. */
export async function getMyDriverProfile(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const [profile, vehicles, user] = await Promise.all([
      DriverProfile.findOne({ user: userId }),
      Vehicle.find({ ownerType: 'driver', owner: userId }).sort({ createdAt: -1 }),
      User.findById(userId).select('name username phone email role roles language'),
    ]);
    const stats = await computeDriverStats(userId, profile);
    return sendSuccess(res, { profile, vehicles, user: user ? publicUser(user) : null, stats });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * PATCH /api/taxi/driver/status — the online/offline switch on the driver
 * home. Persisted on the profile so it survives an app restart.
 *
 * Going online resumes the driver's live trips and resumes accepting requests;
 * going offline pauses accepting requests and hides pending requests.
 */
export async function setDriverStatus(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    if (typeof req.body?.online !== 'boolean') {
      return sendError(res, 'online must be true or false');
    }
    const profile = await DriverProfile.findOne({ user: userId });
    if (!profile) return sendError(res, 'Complete your driver application first', 409);
    if (profile.status !== 'approved') {
      return sendError(res, 'Your driver account is not approved yet', 403);
    }

    const online = req.body.online as boolean;
    const now = new Date();
    if (online && !profile.isOnline) profile.onlineSince = now;
    profile.isOnline = online;
    profile.lastOnlineAt = now;
    await profile.save();

    // Going online resumes the driver's live trips so they can take requests
    // again. Scheduled trips stay scheduled (passengers keep booking them for
    // their departure day); the driver starts one with "Go live" when ready.
    await TaxiTrip.updateMany(
      { driver: userId, status: { $in: ['boarding', 'in_progress'] } },
      { $set: { acceptingRequests: online } },
    );

    const trips = await TaxiTrip.find({ driver: userId })
      .sort({ departureAt: -1 })
      .limit(20)
      .populate('vehicle', 'make modelName color plateNumber seats carType photo');
    return sendSuccess(res, { profile, trips }, online ? 'You are online' : 'You are offline');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * PATCH /api/taxi/driver/profile — edit personal info (name, phone), payout
 * phone and profile photo. Only the provided fields are changed.
 */
export async function updateMyDriverProfile(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const [user, profile] = await Promise.all([
      User.findById(userId),
      DriverProfile.findOne({ user: userId }),
    ]);
    if (!user) return sendError(res, 'Account not found', 404);
    if (!profile) return sendError(res, 'Driver profile not found', 409);

    const b = req.body ?? {};
    if (b.name !== undefined) {
      const name = String(b.name).trim();
      if (name.length < 2) return sendError(res, 'Enter your full name');
      user.name = name;
    }
    if (b.phone !== undefined) {
      const raw = String(b.phone).trim();
      const phone = normalizeRwPhone(raw) || (raw.replace(/\D/g, '').length >= 9 ? raw : '');
      if (!phone) return sendError(res, 'Enter a valid phone number');
      const digits = phone.replace(/\D/g, '');
      const taken = await User.findOne({
        _id: { $ne: user._id },
        phone: { $in: [phone, `+${digits}`, digits] },
      })
        .select('_id')
        .lean();
      if (taken) return sendError(res, 'That phone number is already used by another account', 409);
      user.phone = phone;
    }
    if (b.payoutPhone !== undefined) {
      const payoutPhone = String(b.payoutPhone).trim();
      if (payoutPhone && payoutPhone.replace(/\D/g, '').length < 9) {
        return sendError(res, 'Enter a valid payout phone number');
      }
      profile.payoutPhone = payoutPhone || undefined;
    }
    if (b.payoutMethod !== undefined) {
      if (b.payoutMethod !== 'mom' && b.payoutMethod !== 'airtel') {
        return sendError(res, 'payoutMethod must be mom or airtel');
      }
      profile.payoutMethod = b.payoutMethod;
    }
    if (b.photo !== undefined) {
      if (b.photo === null || b.photo === '') {
        profile.photo = undefined;
      } else if (!isTaxiDocumentUrl(b.photo)) {
        return sendError(res, 'Invalid photo URL');
      } else {
        profile.photo = String(b.photo);
      }
    }

    await Promise.all([user.save(), profile.save()]);
    return sendSuccess(res, { profile, user: publicUser(user) }, 'Profile updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/* -------------------------------------------------------------------------- */
/*                                  Vehicles                                  */
/* -------------------------------------------------------------------------- */

/** POST /api/taxi/driver/vehicles — register a car for admin approval. */
export async function registerVehicle(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const profile = await DriverProfile.findOne({ user: userId });
    if (!profile) {
      return sendError(res, 'Apply as a driver before adding a vehicle', 409);
    }
    if (profile.status !== 'pending' && profile.status !== 'approved') {
      return sendError(res, 'Your driver application must be active to add a vehicle', 403);
    }

    const b = req.body ?? {};
    const make = String(b.make ?? '').trim();
    const modelName = String(b.modelName ?? b.model ?? '').trim();
    const plateNumber = String(b.plateNumber ?? '').trim().toUpperCase();
    if (!make || !modelName || !plateNumber) {
      return sendError(res, 'Make, model and plate number are required');
    }

    const seats = integerInRange(b.seats, 1, 30);
    if (seats === null) return sendError(res, 'Seats must be a whole number between 1 and 30');

    const carType: CarType = CAR_TYPES.includes(b.carType) ? b.carType : 'economy';
    const year = b.year === undefined || b.year === null || b.year === '' ? undefined : integerInRange(b.year, 1980, 2100);
    if (b.year !== undefined && b.year !== null && b.year !== '' && year === null) {
      return sendError(res, 'Year must be between 1980 and 2100');
    }

    const docs = b.documents ?? {};
    if (!isTaxiDocumentUrl(docs.registration) || !isTaxiDocumentUrl(docs.insurance)) {
      return sendError(res, 'Vehicle registration and insurance documents are required');
    }
    if (docs.inspection !== undefined && docs.inspection !== null && docs.inspection !== '' && !isTaxiDocumentUrl(docs.inspection)) {
      return sendError(res, 'Invalid inspection document URL');
    }
    if (b.photo !== undefined && b.photo !== null && b.photo !== '' && !isTaxiDocumentUrl(b.photo)) {
      return sendError(res, 'Invalid vehicle photo URL');
    }

    const insuranceExpiry = parseDate(docs.insuranceExpiry);
    const inspectionExpiry = parseDate(docs.inspectionExpiry);

    const vehicle = await Vehicle.create({
      ownerType: 'driver',
      owner: new mongoose.Types.ObjectId(userId),
      make,
      modelName,
      year,
      color: b.color ? String(b.color).trim() : undefined,
      plateNumber,
      seats,
      carType,
      photo: b.photo || undefined,
      photos: Array.isArray(b.photos) ? b.photos.filter(isTaxiDocumentUrl).slice(0, 8) : undefined,
      documents: {
        registration: docs.registration,
        insurance: docs.insurance,
        inspection: docs.inspection || undefined,
        insuranceExpiry: insuranceExpiry ?? undefined,
        inspectionExpiry: inspectionExpiry ?? undefined,
      },
      status: 'pending',
    });

    return sendSuccess(res, { vehicle }, 'Vehicle submitted for approval', 201);
  } catch (error: any) {
    if (error?.code === 11000) {
      return sendError(res, 'A vehicle with this plate number is already registered', 409);
    }
    if (error?.name === 'ValidationError') return sendError(res, error.message, 400);
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/driver/vehicles — the driver's own cars. */
export async function listMyVehicles(req: AuthRequest, res: Response) {
  try {
    const vehicles = await Vehicle.find({
      ownerType: 'driver',
      owner: req.user!.userId,
    }).sort({ createdAt: -1 });
    return sendSuccess(res, { vehicles });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/* -------------------------------------------------------------------------- */
/*                                Publishing                                  */
/* -------------------------------------------------------------------------- */

const PAST_DEPARTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * POST /api/taxi/driver/trips — publish a scheduled trip (or a "leaving now"
 * trip the driver is about to start).
 *
 * Requires an approved driver, an approved vehicle the driver owns, and a road
 * route from the routing provider (the geometry is stored so the live-booking
 * engine can tell whether the car has passed a pickup point).
 */
export async function publishTrip(req: AuthRequest, res: Response) {
  try {
    const userId = req.user!.userId;
    const profile = await DriverProfile.findOne({ user: userId });
    if (!profile) return sendError(res, 'Complete your driver application first', 409);
    if (profile.status !== 'approved') {
      return sendError(res, 'Your driver account is not approved yet', 403);
    }

    const b = req.body ?? {};
    if (!isTaxiTripType(b.tripType)) {
      return sendError(res, 'tripType must be "shared" or "private"');
    }
    const tripType: TaxiTripType = b.tripType;

    const originName = String(b.originName ?? '').trim();
    const destinationName = String(b.destinationName ?? '').trim();
    const origin = toGeoPoint(b.origin);
    const destination = toGeoPoint(b.destination);
    if (!originName || !destinationName) {
      return sendError(res, 'Origin and destination names are required');
    }
    if (!origin || !destination) {
      return sendError(res, 'Valid origin and destination coordinates are required');
    }

    const stops: ITripStop[] = [];
    if (Array.isArray(b.stops)) {
      for (const raw of b.stops.slice(0, 12)) {
        const point = toGeoPoint(raw?.point ?? raw);
        if (!point) return sendError(res, 'One of the stops has invalid coordinates');
        stops.push({ name: raw?.name ? String(raw.name).trim() : undefined, point });
      }
    }

    const departureAt = parseDate(b.departureAt);
    if (!departureAt) return sendError(res, 'A valid departure date and time is required');
    if (departureAt.getTime() < Date.now() - PAST_DEPARTURE_TOLERANCE_MS) {
      return sendError(res, 'Departure time cannot be in the past');
    }

    if (!b.vehicleId || !mongoose.isValidObjectId(b.vehicleId)) {
      return sendError(res, 'A registered vehicle is required');
    }
    const vehicle = await Vehicle.findOne({ _id: b.vehicleId, ownerType: 'driver', owner: userId });
    if (!vehicle) return sendError(res, 'Vehicle not found', 404);
    if (vehicle.status !== 'approved') {
      return sendError(res, 'This vehicle is not approved yet', 403);
    }

    const seatsTotal =
      b.seatsTotal === undefined || b.seatsTotal === null
        ? vehicle.seats
        : integerInRange(b.seatsTotal, 1, vehicle.seats);
    if (seatsTotal === null || seatsTotal < 1) {
      return sendError(res, `Seats must be between 1 and the vehicle's ${vehicle.seats} seats`);
    }

    const pricePerSeat = Math.floor(Number(b.pricePerSeat));
    if (!Number.isFinite(pricePerSeat) || pricePerSeat <= 0) {
      return sendError(res, 'A positive price per seat is required');
    }
    let privatePrice: number | undefined;
    if (tripType === 'private') {
      privatePrice = Math.floor(Number(b.privatePrice));
      if (!Number.isFinite(privatePrice) || privatePrice <= 0) {
        return sendError(res, 'A positive private (whole vehicle) price is required');
      }
    }

    const waypoints: [number, number][] = [
      origin.coordinates,
      ...stops.map((s) => s.point.coordinates),
      destination.coordinates,
    ];

    let road;
    try {
      road = await getDrivingRoute(waypoints);
    } catch (err) {
      if (err instanceof RoutingUnavailableError) return sendError(res, err.message, 503);
      throw err;
    }

    const trip = await TaxiTrip.create({
      driver: new mongoose.Types.ObjectId(userId),
      vehicle: vehicle._id,
      ownerType: 'driver',
      owner: new mongoose.Types.ObjectId(userId),
      route: {
        originName,
        destinationName,
        origin,
        destination,
        stops,
        geometry: road.geometry,
        distanceMeters: road.distanceMeters,
        durationSeconds: road.durationSeconds,
      },
      departureAt,
      tripType,
      seatsTotal,
      seatsAvailable: seatsTotal,
      pricePerSeat,
      privatePrice,
      currency: 'RWF',
      status: 'scheduled',
      acceptingRequests: true,
    });

    return sendSuccess(res, { trip }, 'Trip published', 201);
  } catch (error: any) {
    if (error?.name === 'ValidationError') return sendError(res, error.message, 400);
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/driver/trips — the driver's own trips (optionally by status). */
export async function listMyTrips(req: AuthRequest, res: Response) {
  try {
    const filter: Record<string, any> = { driver: req.user!.userId };
    const status = req.query.status;
    if (isTaxiTripStatus(status)) filter.status = status;
    const trips = await TaxiTrip.find(filter)
      .sort({ departureAt: -1 })
      .limit(100)
      .populate('vehicle', 'make modelName color plateNumber seats carType photo');
    return sendSuccess(res, { trips });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/driver/trips/:id — one of the driver's own trips. */
export async function getMyTrip(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Trip not found', 404);
    // Scoped to the driver: another driver's trip is indistinguishable from missing.
    const trip = await TaxiTrip.findOne({ _id: id, driver: req.user!.userId }).populate(
      'vehicle',
      'make modelName color plateNumber seats carType photo',
    );
    if (!trip) return sendError(res, 'Trip not found', 404);
    return sendSuccess(res, { trip });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** GET /api/taxi/config — public, non-sensitive taxi rules for the client UI. */
export async function getTaxiConfig(_req: AuthRequest, res: Response) {
  try {
    const settings = await getTaxiSettings();
    return sendSuccess(res, {
      maxDetourKm: settings.maxDetourKm,
      acceptWindowLiveSec: settings.acceptWindowLiveSec,
      acceptWindowScheduledSec: settings.acceptWindowScheduledSec,
      locationStaleSec: settings.locationStaleSec,
      freeCancelBeforeMin: settings.freeCancelBeforeMin,
      driverArrivalWaitMin: settings.driverArrivalWaitMin,
      autoCompleteRadiusM: settings.autoCompleteRadiusM,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** Re-exported for controllers that validate coordinates the same way. */
export type { GeoPoint };
