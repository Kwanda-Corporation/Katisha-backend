import { Response } from 'express';
import RouteSchedule from '../models/RouteSchedule';
import Route from '../models/Route';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../middlewares/auth';

const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

function normalizeDate(value: string | Date): Date {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

async function computeEffectiveTimes(routeId: string, travelDate: Date): Promise<{ configured: boolean; times: string[] }> {
  const date = normalizeDate(travelDate);
  const nextDay = new Date(date);
  nextDay.setDate(nextDay.getDate() + 1);
  const dayOfWeek = date.getDay();

  const [weekly, overrides] = await Promise.all([
    RouteSchedule.find({ route: routeId, kind: 'weekly', dayOfWeek }).select('travelTime -_id'),
    RouteSchedule.find({ route: routeId, kind: 'override', travelDate: { $gte: date, $lt: nextDay } }).select('travelTime action -_id'),
  ]);

  if (weekly.length === 0 && overrides.length === 0) {
    const route = await Route.findById(routeId).select('departureTimes');
    const defaults = Array.isArray(route?.departureTimes) ? route!.departureTimes! : [];
    return { configured: defaults.length > 0, times: defaults.slice().sort() };
  }

  const times = new Set(weekly.map(w => w.travelTime));
  for (const o of overrides) {
    if (o.action === 'add') times.add(o.travelTime);
    else times.delete(o.travelTime);
  }

  return { configured: true, times: Array.from(times).sort() };
}

export async function getWeeklySchedules(req: AuthRequest, res: Response) {
  try {
    const { routeId, agencyId } = req.query;
    const filter: Record<string, any> = { kind: 'weekly' };
    if (routeId) filter.route = routeId;
    if (agencyId) filter.agency = agencyId;

    const weekly = await RouteSchedule.find(filter).sort({ dayOfWeek: 1, travelTime: 1 });
    if (routeId) {
      const route = await Route.findById(routeId).select('departureTimes');
      const defaults = Array.isArray(route?.departureTimes) ? route!.departureTimes! : [];
      if (defaults.length > 0) {
        const explicitDays = new Set(weekly.map(w => w.dayOfWeek));
        const merged: any[] = [...weekly];
        for (let d = 0; d <= 6; d++) {
          if (explicitDays.has(d)) continue;
          for (const t of defaults) {
            merged.push({ dayOfWeek: d, travelTime: t, source: 'route-default' });
          }
        }
        merged.sort((a, b) => (a.dayOfWeek ?? 0) - (b.dayOfWeek ?? 0) || String(a.travelTime).localeCompare(String(b.travelTime)));
        return sendSuccess(res, { weekly: merged });
      }
    }
    return sendSuccess(res, { weekly });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function addWeeklySchedule(req: AuthRequest, res: Response) {
  try {
    const { agencyId, routeId, dayOfWeek, travelTime } = req.body;
    if (!agencyId || !routeId || dayOfWeek === undefined || !travelTime) {
      return sendError(res, 'agencyId, routeId, dayOfWeek, and travelTime are required');
    }
    if (dayOfWeek < 0 || dayOfWeek > 6) return sendError(res, 'dayOfWeek must be between 0 (Sunday) and 6 (Saturday)');
    if (!TIME_REGEX.test(travelTime)) return sendError(res, 'travelTime must be in HH:mm format');

    const route = await Route.findOne({ _id: routeId, agency: agencyId });
    if (!route) return sendError(res, 'Route not found or not owned by the selected agency', 404);

    const existing = await RouteSchedule.findOne({
      agency: agencyId, route: routeId, kind: 'weekly', dayOfWeek, travelTime,
    });
    if (existing) return sendError(res, 'This time is already scheduled on that day');

    const schedule = await RouteSchedule.create({
      agency: agencyId,
      route: routeId,
      kind: 'weekly',
      dayOfWeek,
      travelTime,
      action: 'add',
      createdBy: req.user!.userId,
    });

    return sendSuccess(res, { schedule }, 'Weekly schedule added', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function removeWeeklySchedule(req: AuthRequest, res: Response) {
  try {
    const { agencyId, routeId, dayOfWeek, travelTime } = req.body;
    if (!agencyId || !routeId || dayOfWeek === undefined || !travelTime) {
      return sendError(res, 'agencyId, routeId, dayOfWeek, and travelTime are required');
    }

    const schedule = await RouteSchedule.findOneAndDelete({
      agency: agencyId, route: routeId, kind: 'weekly', dayOfWeek, travelTime,
    });
    if (!schedule) return sendError(res, 'Weekly schedule not found');

    return sendSuccess(res, null, 'Weekly schedule removed');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getOverrides(req: AuthRequest, res: Response) {
  try {
    const { routeId, agencyId, travelDate } = req.query;
    const filter: Record<string, any> = { kind: 'override' };
    if (routeId) filter.route = routeId;
    if (agencyId) filter.agency = agencyId;
    if (travelDate) {
      const date = normalizeDate(travelDate as string);
      const nextDay = new Date(date);
      nextDay.setDate(nextDay.getDate() + 1);
      filter.travelDate = { $gte: date, $lt: nextDay };
    }

    const overrides = await RouteSchedule.find(filter).sort({ travelDate: 1, travelTime: 1 });
    return sendSuccess(res, { overrides });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function addOverride(req: AuthRequest, res: Response) {
  try {
    const { agencyId, routeId, travelDate, travelTime, action } = req.body;
    if (!agencyId || !routeId || !travelDate || !travelTime) {
      return sendError(res, 'agencyId, routeId, travelDate, and travelTime are required');
    }
    if (!TIME_REGEX.test(travelTime)) return sendError(res, 'travelTime must be in HH:mm format');
    const overrideAction = action === 'remove' ? 'remove' : 'add';

    const route = await Route.findOne({ _id: routeId, agency: agencyId });
    if (!route) return sendError(res, 'Route not found or not owned by the selected agency', 404);

    const date = normalizeDate(travelDate);

    const schedule = await RouteSchedule.findOneAndUpdate(
      { agency: agencyId, route: routeId, kind: 'override', travelDate: date, travelTime },
      { action: overrideAction, createdBy: req.user!.userId },
      { new: true, upsert: true }
    );

    return sendSuccess(res, { schedule }, overrideAction === 'add' ? 'Departure added for this date' : 'Departure removed for this date', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function removeOverride(req: AuthRequest, res: Response) {
  try {
    const { agencyId, routeId, travelDate, travelTime } = req.body;
    if (!agencyId || !routeId || !travelDate || !travelTime) {
      return sendError(res, 'agencyId, routeId, travelDate, and travelTime are required');
    }

    const date = normalizeDate(travelDate);
    const schedule = await RouteSchedule.findOneAndDelete({
      agency: agencyId, route: routeId, kind: 'override', travelDate: date, travelTime,
    });
    if (!schedule) return sendError(res, 'Date override not found');

    return sendSuccess(res, null, 'Date override removed');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getEffectiveSchedule(req: AuthRequest, res: Response) {
  try {
    const { routeId, travelDate } = req.query;
    if (!routeId || !travelDate) return sendError(res, 'routeId and travelDate are required');

    const schedule = await computeEffectiveTimes(routeId as string, new Date(travelDate as string));
    return sendSuccess(res, { schedule });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function getPublicSchedule(req: AuthRequest, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const { routeId, travelDate } = req.query;
    if (!routeId || !travelDate) return sendError(res, 'routeId and travelDate are required');

    const schedule = await computeEffectiveTimes(routeId as string, new Date(travelDate as string));
    return sendSuccess(res, schedule);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
