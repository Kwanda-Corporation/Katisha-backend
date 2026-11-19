import { Response } from 'express';
import Booking from '../models/Booking';
import Agency from '../models/Agency';
import Route from '../models/Route';
import User from '../models/User';
import { sendSuccess, sendError } from '../utils/response';
import { agencyFilterForAgent, agentClaimFilter } from '../utils/agentVisibility';
import { AuthRequest } from '../middlewares/auth';

export async function getAdminDashboard(req: AuthRequest, res: Response) {
  try {
    const [
      totalBookings, totalAgencies, totalRoutes, totalUsers,
      pendingBookings, confirmedBookings, todayBookings,
      revenue, bookingsByAgency
    ] = await Promise.all([
      Booking.countDocuments(),
      Agency.countDocuments(),
      Route.countDocuments({ status: 'active' }),
      User.countDocuments({ role: 'user' }),
      Booking.countDocuments({ status: 'pending' }),
      Booking.countDocuments({ status: 'confirmed' }),
      Booking.countDocuments({
        createdAt: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) }
      }),
      Booking.aggregate([
        { $match: { paymentStatus: 'paid' } },
        {
          $group: {
            _id: null,
            ticketPrice: { $sum: '$totalAmount' },
            serviceFee: { $sum: '$systemFee' },
            processingFee: { $sum: '$paymentFee' },
          },
        },
      ]),
      Booking.aggregate([
        { $group: { _id: '$agency', count: { $sum: 1 } } },
        { $lookup: { from: 'agencies', localField: '_id', foreignField: '_id', as: 'agency' } },
        { $unwind: { path: '$agency', preserveNullAndEmptyArrays: true } },
        { $project: { agencyId: '$_id', agencyName: '$agency.name', count: 1, _id: 0 } },
        { $sort: { count: -1 } },
      ]),
    ]);

    const recentBookings = await Booking.find()
      .populate('agency', 'name')
      .populate('route', 'origin destination via')
      .populate('user', 'name phone')
      .sort({ createdAt: -1 })
      .limit(10);

    const revenueAgg = revenue[0];
    const ticketRevenue = revenueAgg?.ticketPrice || 0;
    const serviceFeeRevenue = revenueAgg?.serviceFee || 0;
    const processingFees = revenueAgg?.processingFee || 0;

    return sendSuccess(res, {
      stats: {
        totalBookings, totalAgencies, totalRoutes, totalUsers,
        pendingBookings, confirmedBookings, todayBookings,
        totalRevenue: ticketRevenue,
        ticketRevenue,
        serviceFeeRevenue,
        processingFees,
        paidByUsers: Math.round(ticketRevenue + serviceFeeRevenue + processingFees),
      },
      bookingsByAgency,
      recentBookings,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgencyDashboard(req: AuthRequest, res: Response) {
  try {
    const agencies = await Agency.find({ createdBy: req.user!.userId }).select('_id');
    const agencyIds = agencies.map(a => a._id);

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [totalBookings, pendingBookings, confirmedBookings, todayBookings, revenue] = await Promise.all([
      Booking.countDocuments({ agency: { $in: agencyIds } }),
      Booking.countDocuments({ agency: { $in: agencyIds }, status: 'pending' }),
      Booking.countDocuments({ agency: { $in: agencyIds }, status: 'confirmed' }),
      Booking.countDocuments({ agency: { $in: agencyIds }, createdAt: { $gte: today } }),
      Booking.aggregate([
        { $match: { agency: { $in: agencyIds }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
    ]);

    const recentBookings = await Booking.find({ agency: { $in: agencyIds } })
      .populate('user', 'name phone')
      .populate('route', 'origin destination via')
      .sort({ createdAt: -1 })
      .limit(10);

    return sendSuccess(res, {
      stats: {
        totalBookings, pendingBookings, confirmedBookings,
        todayBookings, totalRevenue: revenue[0]?.total || 0,
      },
      recentBookings,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getAgentDashboard(req: AuthRequest, res: Response) {
  try {
    const agent = await User.findById(req.user!.userId).select('agency');
    if (!agent) return sendError(res, 'Agent not found', 404);

    // Hide bookings another agent has confirmed: on the dashboard they are
    // shown as "confirmed" even though only their owner can move them on.
    const routeFilter: any = {
      ...(await agencyFilterForAgent(agent)),
      $and: [agentClaimFilter(agent._id)],
    };

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const [pendingConfirmations, todayConfirmed, todayIssued, totalConfirmed, totalIssued, todayBookings] = await Promise.all([
      Booking.countDocuments({ ...routeFilter, status: 'pending' }),
      Booking.countDocuments({ ...routeFilter, status: 'confirmed', travelDate: { $gte: today, $lt: tomorrow } }),
      Booking.countDocuments({ ...routeFilter, status: 'issued', travelDate: { $gte: today, $lt: tomorrow } }),
      Booking.countDocuments({ ...routeFilter, status: 'confirmed' }),
      Booking.countDocuments({ ...routeFilter, status: 'issued' }),
      Booking.find({ ...routeFilter, travelDate: { $gte: today, $lt: tomorrow } })
        .populate('user', 'name phone')
        .populate('route', 'origin destination via')
        .populate('agency', 'name')
        .sort({ travelTime: 1 }),
    ]);

    return sendSuccess(res, {
      stats: { pendingConfirmations, todayConfirmed, todayIssued, totalConfirmed, totalIssued },
      todayBookings,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
