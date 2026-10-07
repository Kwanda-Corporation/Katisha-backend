import { Response } from 'express';
import DepartureBlock from '../models/DepartureBlock';
import Route from '../models/Route';
import RouteSchedule from '../models/RouteSchedule';
import Booking from '../models/Booking';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../middlewares/auth';

const DEFAULT_TIME_SLOTS = ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00',
  '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'];

export async function getBlockedDepartures(req: AuthRequest, res: Response) {
  try {
    if (!req.user?.agency) return sendError(res, 'No agency assigned', 400);

    const { travelDate } = req.query;
    if (!travelDate) return sendError(res, 'travelDate is required');

    const date = new Date(travelDate as string);
    date.setHours(0, 0, 0, 0);
    const nextDay = new Date(date);
    nextDay.setDate(nextDay.getDate() + 1);

    const blocks = await DepartureBlock.find({
      agency: req.user.agency,
      travelDate: { $gte: date, $lt: nextDay },
    }).populate('route', 'origin destination');

    return sendSuccess(res, { blocks });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function blockDeparture(req: AuthRequest, res: Response) {
  try {
    if (!req.user?.agency) return sendError(res, 'No agency assigned', 400);

    const { routeId, travelDate, travelTime, reason } = req.body;
    if (!routeId || !travelDate || !travelTime) {
      return sendError(res, 'routeId, travelDate, and travelTime are required');
    }

    const route = await Route.findOne({ _id: routeId, agency: req.user.agency });
    if (!route) return sendError(res, 'Route not found or not owned by your agency', 404);

    const date = new Date(travelDate);
    date.setHours(0, 0, 0, 0);

    const existing = await DepartureBlock.findOne({
      agency: req.user.agency,
      route: routeId,
      travelDate: date,
      travelTime,
    });

    if (existing) return sendError(res, 'This departure is already blocked');

    const block = await DepartureBlock.create({
      agency: req.user.agency,
      route: routeId,
      travelDate: date,
      travelTime,
      blockedBy: req.user.userId,
      reason,
    });

    return sendSuccess(res, { block }, 'Departure blocked successfully', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function unblockDeparture(req: AuthRequest, res: Response) {
  try {
    if (!req.user?.agency) return sendError(res, 'No agency assigned', 400);

    const { routeId, travelDate, travelTime } = req.body;
    if (!routeId || !travelDate || !travelTime) {
      return sendError(res, 'routeId, travelDate, and travelTime are required');
    }

    const date = new Date(travelDate);
    date.setHours(0, 0, 0, 0);

    const block = await DepartureBlock.findOneAndDelete({
      agency: req.user.agency,
      route: routeId,
      travelDate: date,
      travelTime,
    });

    if (!block) return sendError(res, 'Block not found');

    return sendSuccess(res, null, 'Departure unblocked successfully');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getBlockedDates(req: AuthRequest, res: Response) {
  try {
    if (!req.user?.agency) return sendError(res, 'No agency assigned', 400);

    const { startDate, endDate } = req.query;
    if (!startDate || !endDate) return sendError(res, 'startDate and endDate are required');

    const start = new Date(startDate as string);
    start.setHours(0, 0, 0, 0);
    const end = new Date(endDate as string);
    end.setHours(23, 59, 59, 999);

    const blocks = await DepartureBlock.aggregate([
      { $match: { agency: req.user.agency, travelDate: { $gte: start, $lte: end } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$travelDate' } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]);

    const blockedDates: Record<string, number> = {};
    for (const b of blocks) {
      blockedDates[b._id] = b.count;
    }

    return sendSuccess(res, { blockedDates });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getBlockedDeparturesPublic(req: AuthRequest, res: Response) {
  try {
    const { routeId, travelDate } = req.query;
    if (!routeId || !travelDate) return sendError(res, 'routeId and travelDate are required');

    const date = new Date(travelDate as string);
    date.setHours(0, 0, 0, 0);
    const nextDay = new Date(date);
    nextDay.setDate(nextDay.getDate() + 1);

    const route = await Route.findById(routeId).select('agency');
    if (!route) return sendError(res, 'Route not found', 404);

    const blocks = await DepartureBlock.find({
      agency: route.agency,
      route: routeId,
      travelDate: { $gte: date, $lt: nextDay },
    }).select('travelTime -_id');

    const blockedTimes = blocks.map(b => b.travelTime);

    return sendSuccess(res, { blockedTimes });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getDepartureSchedule(req: AuthRequest, res: Response) {
  try {
    if (!req.user?.agency) return sendError(res, 'No agency assigned', 400);

    const { travelDate } = req.query;
    if (!travelDate) return sendError(res, 'travelDate is required');

    const date = new Date(travelDate as string);
    date.setHours(0, 0, 0, 0);
    const nextDay = new Date(date);
    nextDay.setDate(nextDay.getDate() + 1);

    const routes = await Route.find({ agency: req.user.agency, status: 'active' });
    const routeIds = routes.map(r => r._id);

    const [blocks, scheduleWeekly, scheduleOverrides] = await Promise.all([
      DepartureBlock.find({
        agency: req.user.agency,
        route: { $in: routeIds },
        travelDate: { $gte: date, $lt: nextDay },
      }),
      RouteSchedule.find({
        agency: req.user.agency,
        route: { $in: routeIds },
        kind: 'weekly',
        dayOfWeek: date.getDay(),
      }),
      RouteSchedule.find({
        agency: req.user.agency,
        route: { $in: routeIds },
        kind: 'override',
        travelDate: { $gte: date, $lt: nextDay },
      }),
    ]);

    const blockSet = new Set(
      blocks.map(b => `${b.route.toString()}_${b.travelTime}`)
    );

    const scheduledByRoute = new Map<string, string[]>();
    for (const route of routes) {
      const times = new Set(
        scheduleWeekly.filter(s => s.route.toString() === route._id.toString()).map(s => s.travelTime)
      );
      for (const o of scheduleOverrides) {
        if (o.route.toString() !== route._id.toString()) continue;
        if (o.action === 'add') times.add(o.travelTime);
        else times.delete(o.travelTime);
      }
      if (times.size > 0) scheduledByRoute.set(route._id.toString(), Array.from(times).sort());
    }

    const departures = routes.map(route => {
      const timeSlots = scheduledByRoute.get(route._id.toString())
        || (Array.isArray(route.departureTimes) && route.departureTimes.length > 0 ? route.departureTimes.slice().sort() : DEFAULT_TIME_SLOTS);
      
      const todayBookings = Booking.aggregate([
        {
          $match: {
            agency: req.user!.agency,
            route: route._id,
            travelDate: { $gte: date, $lt: nextDay },
            status: { $in: ['confirmed', 'pending'] },
          }
        },
        {
          $group: {
            _id: '$travelTime',
            bookingCount: { $sum: 1 },
            totalSeats: { $sum: '$seats' },
          }
        }
      ]);

      return { route, timeSlots, blockSet, todayBookings };
    });

    const schedule = [];
    for (const dep of departures) {
      const bookingData = await dep.todayBookings;
      const bookingsByTime: Record<string, { count: number; seats: number }> = {};
      for (const b of bookingData) {
        bookingsByTime[b._id] = { count: b.bookingCount, seats: b.totalSeats };
      }

      for (const time of dep.timeSlots) {
        const key = `${dep.route._id}_${time}`;
        const isBlocked = dep.blockSet.has(key);
        const bookingInfo = bookingsByTime[time];

        schedule.push({
          route: {
            _id: dep.route._id,
            origin: dep.route.origin,
            destination: dep.route.destination,
          },
          travelDate: date,
          travelTime: time,
          status: isBlocked ? 'blocked' : 'open',
          bookingCount: bookingInfo?.count || 0,
          seatCount: bookingInfo?.seats || 0,
        });
      }
    }

    return sendSuccess(res, { schedule });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
