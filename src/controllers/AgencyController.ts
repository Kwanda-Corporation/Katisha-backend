import { Response } from 'express';
import Agency from '../models/Agency';
import Route from '../models/Route';
import User from '../models/User';
import Booking from '../models/Booking';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../middlewares/auth';

export async function createAgency(req: AuthRequest, res: Response) {
  try {
    const { name, email, phone, address, provinces, accountNumber, accountType, accountName } = req.body;
    
    if (!name || !email || !phone || !accountNumber || !accountType || !accountName) {
      return sendError(res, 'Name, email, phone, account info are required');
    }

    const agency = await Agency.create({
      name, email, phone, address, provinces: provinces || [],
      accountNumber, accountType, accountName,
      createdBy: req.user!.userId,
    });

    return sendSuccess(res, { agency }, 'Agency created', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgencies(req: AuthRequest, res: Response) {
  try {
    let filter: any = {};
    if (req.user?.role === 'agency_admin') {
      filter.createdBy = req.user.userId;
    }
    if (req.query.status) filter.status = req.query.status;

    const agencies = await Agency.find(filter).populate('createdBy', 'name email').sort({ createdAt: -1 });
    return sendSuccess(res, { agencies });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgency(req: AuthRequest, res: Response) {
  try {
    const agency = await Agency.findById(req.params.id).populate('createdBy', 'name email');
    if (!agency) return sendError(res, 'Agency not found', 404);
    const data: any = agency.toObject();
    if (!data.busLayout) {
      data.busLayout = { enabled: false, rows: 10, leftPerRow: 2, rightPerRow: 2 };
    }
    if (!data.blockedDates) data.blockedDates = [];
    return sendSuccess(res, { agency: data });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function updateAgency(req: AuthRequest, res: Response) {
  try {
    const allowedFields = ['name', 'email', 'phone', 'address', 'provinces', 'accountNumber', 'accountType', 'accountName', 'logo', 'workingHours', 'busLayout', 'isActive', 'blockedDates', 'status', 'featured'];
    const updates: Record<string, any> = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    const agency = await Agency.findByIdAndUpdate(req.params.id, updates, { new: true });
    if (!agency) return sendError(res, 'Agency not found', 404);
    return sendSuccess(res, { agency }, 'Agency updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgencyStats(req: AuthRequest, res: Response) {
  try {
    const agencyId = req.params.id;
    const [totalBookings, confirmedBookings, pendingBookings, totalRevenue, routesCount] = await Promise.all([
      Booking.countDocuments({ agency: agencyId }),
      Booking.countDocuments({ agency: agencyId, status: 'confirmed' }),
      Booking.countDocuments({ agency: agencyId, status: 'pending' }),
      Booking.aggregate([
        { $match: { agency: agencyId as any, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Route.countDocuments({ agency: agencyId }),
    ]);

    return sendSuccess(res, {
      stats: {
        totalBookings,
        confirmedBookings,
        pendingBookings,
        totalRevenue: totalRevenue[0]?.total || 0,
        routesCount,
      },
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getPublicAgencies(req: AuthRequest, res: Response) {
  try {
    const agencies = await Agency.find({ status: 'active' }).select('name email phone address logo provinces workingHours featured').sort({ featured: -1, name: 1 });
    return sendSuccess(res, { agencies });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getPublicAgencyById(req: AuthRequest, res: Response) {
  try {
    const agency = await Agency.findById(req.params.id).select('name phone address logo provinces workingHours busLayout blockedDates');
    if (!agency) return sendError(res, 'Agency not found', 404);
    const data: any = agency.toObject();
    if (!data.busLayout) {
      data.busLayout = { enabled: false, rows: 10, leftPerRow: 2, rightPerRow: 2 };
    }
    if (!data.blockedDates) data.blockedDates = [];
    return sendSuccess(res, { agency: data });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
