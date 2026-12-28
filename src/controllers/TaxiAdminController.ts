import { Response } from 'express';
import mongoose from 'mongoose';
import { AuthRequest } from '../middlewares/auth';
import { sendError, sendSuccess } from '../utils/response';
import DriverProfile from '../models/DriverProfile';
import Vehicle from '../models/Vehicle';
import AuditLog from '../models/AuditLog';
import {
  canTransitionDriverApproval,
  canTransitionVehicleStatus,
  DRIVER_APPROVAL_STATUSES,
  DriverApprovalStatus,
  VEHICLE_STATUSES,
  VehicleStatus,
} from '../utils/taxiStatus';
import { notifyTaxiUser } from '../services/TaxiNotificationService';

function isDriverApprovalStatus(value: unknown): value is DriverApprovalStatus {
  return typeof value === 'string' && (DRIVER_APPROVAL_STATUSES as readonly string[]).includes(value);
}

function isVehicleStatus(value: unknown): value is VehicleStatus {
  return typeof value === 'string' && (VEHICLE_STATUSES as readonly string[]).includes(value);
}

function userIdOf(user: any): string {
  return String(user?._id ?? user ?? '');
}

/* -------------------------------------------------------------------------- */
/*                          Driver applications queue                         */
/* -------------------------------------------------------------------------- */

/** GET /api/taxi/admin/drivers?status=pending — applications with the driver's cars. */
export async function listDrivers(req: AuthRequest, res: Response) {
  try {
    const filter: Record<string, any> = {};
    if (isDriverApprovalStatus(req.query.status)) filter.status = req.query.status;

    const profiles = await DriverProfile.find(filter)
      .sort({ submittedAt: -1, createdAt: -1 })
      .limit(200)
      .populate('user', 'name phone email username role roles')
      .populate('reviewedBy', 'name')
      .lean();

    const ownerIds = profiles
      .map((p: any) => p.user?._id)
      .filter(Boolean);
    const vehicles = ownerIds.length
      ? await Vehicle.find({ ownerType: 'driver', owner: { $in: ownerIds } })
          .sort({ createdAt: -1 })
          .lean()
      : [];

    const drivers = profiles.map((p: any) => ({
      ...p,
      vehicles: vehicles.filter((v: any) => String(v.owner) === String(p.user?._id)),
    }));

    return sendSuccess(res, { drivers });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * PATCH /api/taxi/admin/drivers/:id/review — approve or reject an application.
 * Body: { action: 'approve' | 'reject', reason?, note? }
 */
export async function reviewDriver(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Driver application not found', 404);

    const profile = await DriverProfile.findById(id);
    if (!profile) return sendError(res, 'Driver application not found', 404);

    const { action, reason, note } = req.body ?? {};
    if (action !== 'approve' && action !== 'reject') {
      return sendError(res, 'action must be "approve" or "reject"');
    }
    const target: DriverApprovalStatus = action === 'approve' ? 'approved' : 'rejected';
    const trimmedReason = String(reason ?? '').trim();
    if (target === 'rejected' && !trimmedReason) {
      return sendError(res, 'A rejection reason is required');
    }
    if (!canTransitionDriverApproval(profile.status, target)) {
      return sendError(res, `Cannot ${action} a driver application that is ${profile.status}`, 409);
    }

    const previous = profile.status;
    profile.status = target;
    profile.reviewedBy = new mongoose.Types.ObjectId(req.user!.userId);
    profile.reviewedAt = new Date();
    profile.reviewNote = note ? String(note).trim().slice(0, 1000) : undefined;
    profile.rejectionReason = target === 'rejected' ? trimmedReason.slice(0, 1000) : undefined;
    await profile.save();

    await AuditLog.create({
      action: target === 'approved' ? 'taxi_driver_approved' : 'taxi_driver_rejected',
      entityType: 'DriverProfile',
      entityId: profile._id,
      actor: new mongoose.Types.ObjectId(req.user!.userId),
      subject: String(profile.user),
      before: { status: previous },
      after: { status: target, reason: target === 'rejected' ? trimmedReason : undefined, note: profile.reviewNote },
    });

    await notifyTaxiUser({
      userId: profile.user,
      type: target === 'approved' ? 'taxi_driver_approved' : 'taxi_driver_rejected',
      title: target === 'approved' ? 'Driver account approved' : 'Driver application needs changes',
      message:
        target === 'approved'
          ? 'Your driver account is approved. Add your car if you have not yet, then publish your first trip.'
          : `Your driver application was rejected: ${trimmedReason}`,
      data: { driverStatus: target },
    });

    return sendSuccess(res, { profile }, target === 'approved' ? 'Driver approved' : 'Driver rejected');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/* -------------------------------------------------------------------------- */
/*                              Vehicle approvals                             */
/* -------------------------------------------------------------------------- */

/** GET /api/taxi/admin/vehicles?status=pending — car registrations awaiting review. */
export async function listVehicles(req: AuthRequest, res: Response) {
  try {
    const filter: Record<string, any> = {};
    if (isVehicleStatus(req.query.status)) filter.status = req.query.status;

    const vehicles = await Vehicle.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .populate('owner', 'name phone email')
      .populate('reviewedBy', 'name')
      .lean();

    return sendSuccess(res, { vehicles });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/**
 * PATCH /api/taxi/admin/vehicles/:id/review — approve or reject a vehicle.
 * Body: { action: 'approve' | 'reject', reason?, note? }
 */
export async function reviewVehicle(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return sendError(res, 'Vehicle not found', 404);

    const vehicle = await Vehicle.findById(id);
    if (!vehicle) return sendError(res, 'Vehicle not found', 404);

    const { action, reason, note } = req.body ?? {};
    if (action !== 'approve' && action !== 'reject') {
      return sendError(res, 'action must be "approve" or "reject"');
    }
    const target: VehicleStatus = action === 'approve' ? 'approved' : 'rejected';
    const trimmedReason = String(reason ?? '').trim();
    if (target === 'rejected' && !trimmedReason) {
      return sendError(res, 'A rejection reason is required');
    }
    if (!canTransitionVehicleStatus(vehicle.status, target)) {
      return sendError(res, `Cannot ${action} a vehicle that is ${vehicle.status}`, 409);
    }

    const previous = vehicle.status;
    vehicle.status = target;
    vehicle.reviewedBy = new mongoose.Types.ObjectId(req.user!.userId);
    vehicle.reviewedAt = new Date();
    vehicle.reviewNote = note ? String(note).trim().slice(0, 1000) : undefined;
    vehicle.rejectionReason = target === 'rejected' ? trimmedReason.slice(0, 1000) : undefined;
    await vehicle.save();

    await AuditLog.create({
      action: target === 'approved' ? 'taxi_vehicle_approved' : 'taxi_vehicle_rejected',
      entityType: 'Vehicle',
      entityId: vehicle._id,
      actor: new mongoose.Types.ObjectId(req.user!.userId),
      subject: String(vehicle.owner),
      before: { status: previous },
      after: { status: target, reason: target === 'rejected' ? trimmedReason : undefined, note: vehicle.reviewNote },
    });

    await notifyTaxiUser({
      userId: vehicle.owner,
      type: target === 'approved' ? 'taxi_vehicle_approved' : 'taxi_vehicle_rejected',
      title: target === 'approved' ? 'Vehicle approved' : 'Vehicle needs changes',
      message:
        target === 'approved'
          ? `Your vehicle ${vehicle.plateNumber} is approved and can be used to publish trips.`
          : `Your vehicle ${vehicle.plateNumber} was rejected: ${trimmedReason}`,
      data: { vehicleId: String(vehicle._id), vehicleStatus: target },
    });

    return sendSuccess(res, { vehicle }, target === 'approved' ? 'Vehicle approved' : 'Vehicle rejected');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
