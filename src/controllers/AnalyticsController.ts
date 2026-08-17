import { Response } from 'express';
import Booking from '../models/Booking';
import Agency from '../models/Agency';
import { AuthRequest } from '../middlewares/auth';
import { sendSuccess, sendError } from '../utils/response';
import User from '../models/User';

export async function getAgencyAnalytics(req: AuthRequest, res: Response) {
  try {
    const agencyIds = req.user?.role === 'agency_admin'
      ? (await Agency.find({ createdBy: req.user.userId }).select('_id')).map(a => a._id)
      : [req.user?.agency].filter(Boolean);

    if (!agencyIds.length) return sendError(res, 'No agency found', 404);

    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfWeek = new Date(startOfDay);
    startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const hasDateRange = !!(req.query.startDate || req.query.endDate);

    let rangeStart: Date;
    let rangeEnd: Date | undefined;
    if (hasDateRange) {
      rangeStart = req.query.startDate ? new Date(req.query.startDate as string) : new Date(0);
      rangeEnd = req.query.endDate ? (() => { const d = new Date(req.query.endDate as string); d.setHours(23, 59, 59, 999); return d; })() : undefined;
    } else {
      rangeStart = new Date(startOfDay);
      rangeStart.setDate(rangeStart.getDate() - 29);
    }

    const dateMatch: any = hasDateRange ? { createdAt: { $gte: rangeStart } } : {};
    if (hasDateRange && rangeEnd) dateMatch.createdAt.$lte = rangeEnd;
    const dateAgencyFilter = { ...dateMatch, agency: { $in: agencyIds } };

    const [
      totalBookings,
      dayBookings,
      weekBookings,
      monthBookings,
      revenue,
      dayRevenue,
      weekRevenue,
      monthRevenue,
      routeBookings,
      dailySeries,
      agentStats,
      statusBreakdown,
      recentBookings,
    ] = await Promise.all([
      Booking.countDocuments({ ...dateAgencyFilter }),
      Booking.countDocuments({ ...dateAgencyFilter, createdAt: { $gte: startOfDay } }),
      Booking.countDocuments({ ...dateAgencyFilter, createdAt: { $gte: startOfWeek } }),
      Booking.countDocuments({ ...dateAgencyFilter, createdAt: { $gte: startOfMonth } }),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' }, fees: { $sum: '$systemFee' }, net: { $sum: '$agencyAmount' } } },
      ]),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter, createdAt: { $gte: startOfDay }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter, createdAt: { $gte: startOfWeek }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter, createdAt: { $gte: startOfMonth }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter } },
        { $group: { _id: '$route', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
        { $lookup: { from: 'routes', localField: '_id', foreignField: '_id', as: 'route' } },
        { $unwind: { path: '$route', preserveNullAndEmptyArrays: true } },
      ]),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter } },
        { $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 },
            revenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter, status: { $in: ['confirmed', 'rejected'] } } },
        { $group: {
            _id: { $ifNull: ['$confirmedBy', '$rejectedBy'] },
            confirmed: { $sum: { $cond: [{ $eq: ['$status', 'confirmed'] }, 1, 0] } },
            rejected: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          },
        },
        { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'agent' } },
        { $unwind: { path: '$agent', preserveNullAndEmptyArrays: true } },
        { $project: { _id: 0, agentName: '$agent.name', agentUsername: '$agent.username', confirmed: 1, rejected: 1 } },
      ]),
      Booking.aggregate([
        { $match: { ...dateAgencyFilter } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      Booking.find({ ...dateAgencyFilter })
        .populate('route', 'origin destination price')
        .populate('user', 'name email')
        .populate('handledBy', 'name username')
        .populate('confirmedBy', 'name username')
        .populate('rejectedBy', 'name username')
        .sort({ createdAt: -1 })
        .limit(50),
    ]);

    const statusMap: Record<string, number> = { pending: 0, confirmed: 0, rejected: 0, cancelled: 0 };
    statusBreakdown.forEach((s: any) => { statusMap[s._id] = s.count; });

    return sendSuccess(res, {
      overview: { totalBookings, dayBookings, weekBookings, monthBookings },
      revenue: {
        total: revenue[0]?.total || 0,
        systemFees: revenue[0]?.fees || 0,
        netRevenue: revenue[0]?.net || 0,
        dayRevenue: dayRevenue[0]?.total || 0,
        weekRevenue: weekRevenue[0]?.total || 0,
        monthRevenue: monthRevenue[0]?.total || 0,
      },
      statusBreakdown: statusMap,
      dailySeries,
      agentStats,
      topRoutes: routeBookings.map(r => ({
        routeId: r._id, count: r.count, origin: r.route?.origin || 'Unknown', destination: r.route?.destination || 'Unknown',
      })),
      recentBookings,
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getSystemAnalytics(req: AuthRequest, res: Response) {
  try {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfWeek = new Date(startOfDay);
    startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfLast14 = new Date(startOfDay);
    startOfLast14.setDate(startOfLast14.getDate() - 13);

    const [
      totalBookings,
      totalRevenue,
      dayBookings,
      weekBookings,
      monthBookings,
      dayRevenue,
      weekRevenue,
      monthRevenue,
      dayFees,
      weekFees,
      monthFees,
      totalUsers,
      totalAgencies,
      routeBookings,
      agencyBookings,
      statusAgg,
      paymentAgg,
      mixAgg,
      seatsAgg,
      dailyAgg,
    ] = await Promise.all([
      Booking.countDocuments(),
      Booking.aggregate([
        { $match: { paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' }, fees: { $sum: '$systemFee' } } },
      ]),
      Booking.countDocuments({ createdAt: { $gte: startOfDay } }),
      Booking.countDocuments({ createdAt: { $gte: startOfWeek } }),
      Booking.countDocuments({ createdAt: { $gte: startOfMonth } }),
      Booking.aggregate([
        { $match: { createdAt: { $gte: startOfDay }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Booking.aggregate([
        { $match: { createdAt: { $gte: startOfWeek }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Booking.aggregate([
        { $match: { createdAt: { $gte: startOfMonth }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      Booking.aggregate([
        { $match: { createdAt: { $gte: startOfDay }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$systemFee' } } },
      ]),
      Booking.aggregate([
        { $match: { createdAt: { $gte: startOfWeek }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$systemFee' } } },
      ]),
      Booking.aggregate([
        { $match: { createdAt: { $gte: startOfMonth }, paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$systemFee' } } },
      ]),
      User.countDocuments(),
      Agency.countDocuments(),
      Booking.aggregate([
        { $group: { _id: '$route', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
        { $lookup: { from: 'routes', localField: '_id', foreignField: '_id', as: 'route' } },
        { $unwind: { path: '$route', preserveNullAndEmptyArrays: true } },
      ]),
      Booking.aggregate([
        { $group: { _id: '$agency', count: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] } }, systemFees: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$systemFee', 0] } } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
        { $lookup: { from: 'agencies', localField: '_id', foreignField: '_id', as: 'agency' } },
        { $unwind: { path: '$agency', preserveNullAndEmptyArrays: true } },
      ]),
      Booking.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      Booking.aggregate([
        { $group: { _id: '$paymentStatus', count: { $sum: 1 } } },
      ]),
      Booking.aggregate([
        { $group: { _id: { $cond: [{ $eq: ['$isGuest', true] }, 'guest', 'registered'] }, count: { $sum: 1 } } },
      ]),
      Booking.aggregate([
        { $group: { _id: null, seats: { $sum: '$seats' } } },
      ]),
      Booking.aggregate([
        { $match: { createdAt: { $gte: startOfLast14 } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 },
            revenue: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'paid'] }, '$totalAmount', 0] } },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const statusMap: Record<string, number> = { pending: 0, confirmed: 0, issued: 0, rejected: 0, cancelled: 0 };
    statusAgg.forEach((s: any) => { if (s._id in statusMap) statusMap[s._id] = s.count; });

    const paymentMap: Record<string, number> = { pending: 0, processing: 0, paid: 0, failed: 0, refunded: 0 };
    paymentAgg.forEach((p: any) => { if (p._id in paymentMap) paymentMap[p._id] = p.count; });

    const mix: Record<string, number> = { guest: 0, registered: 0 };
    mixAgg.forEach((m: any) => { mix[m._id] = m.count; });

    const dailyByDay: Record<string, { count: number; revenue: number }> = {};
    dailyAgg.forEach((d: any) => { dailyByDay[d._id] = { count: d.count, revenue: d.revenue }; });

    const dailySeries: { date: string; count: number; revenue: number }[] = [];
    for (let i = 0; i < 14; i++) {
      const d = new Date(startOfLast14);
      d.setDate(startOfLast14.getDate() + i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      dailySeries.push({ date: key, count: dailyByDay[key]?.count || 0, revenue: dailyByDay[key]?.revenue || 0 });
    }

    return sendSuccess(res, {
      overview: {
        totalBookings,
        totalUsers,
        totalAgencies,
        dayBookings,
        weekBookings,
        monthBookings,
        totalSeats: seatsAgg[0]?.seats || 0,
      },
      revenue: {
        total: totalRevenue[0]?.total || 0,
        systemFees: totalRevenue[0]?.fees || 0,
        netRevenue: (totalRevenue[0]?.total || 0) - (totalRevenue[0]?.fees || 0),
        dayRevenue: dayRevenue[0]?.total || 0,
        weekRevenue: weekRevenue[0]?.total || 0,
        monthRevenue: monthRevenue[0]?.total || 0,
        daySystemFees: dayFees[0]?.total || 0,
        weekSystemFees: weekFees[0]?.total || 0,
        monthSystemFees: monthFees[0]?.total || 0,
      },
      statusBreakdown: statusMap,
      paymentBreakdown: paymentMap,
      bookingMix: mix,
      totalSeats: seatsAgg[0]?.seats || 0,
      dailySeries,
      topRoutes: routeBookings.map(r => ({
        count: r.count,
        origin: r.route?.origin || 'Unknown',
        destination: r.route?.destination || 'Unknown',
      })),
      agencyBookings: agencyBookings.map(a => ({
        count: a.count,
        revenue: a.revenue,
        systemFees: a.systemFees || 0,
        name: a.agency?.name || 'Unknown',
      })),
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
