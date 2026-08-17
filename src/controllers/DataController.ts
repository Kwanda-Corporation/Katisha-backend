import { Request, Response } from 'express';
import { sendSuccess } from '../utils/response';
import Agency from '../models/Agency';
import Route from '../models/Route';

const RWANDA_DISTRICTS = [
  { value: 'gasabo', label: 'Gasabo' },
  { value: 'kicukiro', label: 'Kicukiro' },
  { value: 'nyarugenge', label: 'Nyarugenge' },
  { value: 'bugesera', label: 'Bugesera' },
  { value: 'gatsibo', label: 'Gatsibo' },
  { value: 'kayonza', label: 'Kayonza' },
  { value: 'kirehe', label: 'Kirehe' },
  { value: 'ngoma', label: 'Ngoma' },
  { value: 'nyagatare', label: 'Nyagatare' },
  { value: 'rwamagana', label: 'Rwamagana' },
  { value: 'burera', label: 'Burera' },
  { value: 'gakenke', label: 'Gakenke' },
  { value: 'gicumbi', label: 'Gicumbi' },
  { value: 'musanze', label: 'Musanze' },
  { value: 'rulindo', label: 'Rulindo' },
  { value: 'gisagara', label: 'Gisagara' },
  { value: 'huye', label: 'Huye' },
  { value: 'kamonyi', label: 'Kamonyi' },
  { value: 'muhanga', label: 'Muhanga' },
  { value: 'nyamagabe', label: 'Nyamagabe' },
  { value: 'nyanza', label: 'Nyanza' },
  { value: 'nyaruguru', label: 'Nyaruguru' },
  { value: 'ruhango', label: 'Ruhango' },
  { value: 'karongi', label: 'Karongi' },
  { value: 'ngororero', label: 'Ngororero' },
  { value: 'nyabihu', label: 'Nyabihu' },
  { value: 'nyamasheke', label: 'Nyamasheke' },
  { value: 'rubavu', label: 'Rubavu' },
  { value: 'rusizi', label: 'Rusizi' },
  { value: 'rutsiro', label: 'Rutsiro' },
];

const EAST_AFRICA_CITIES = [
  { country: 'Rwanda', cities: ['Kigali', 'Musanze', 'Rubavu', 'Rusizi', 'Huye', 'Nyagatare', 'Kayonza'] },
  { country: 'Kenya', cities: ['Nairobi', 'Mombasa', 'Kisumu', 'Nakuru', 'Eldoret'] },
  { country: 'Uganda', cities: ['Kampala', 'Entebbe', 'Jinja', 'Mbarara', 'Gulu', 'Fort Portal'] },
  { country: 'Tanzania', cities: ['Dodoma', 'Dar es Salaam', 'Arusha', 'Mwanza', 'Mbeya', 'Zanzibar'] },
];

const RWANDA_PROVINCES = [
  'City of Kigali', 'Eastern Province', 'Northern Province', 'Southern Province', 'Western Province',
];

export function getDistricts(_req: Request, res: Response) {
  return sendSuccess(res, { districts: RWANDA_DISTRICTS });
}

export function getEastAfricaCities(_req: Request, res: Response) {
  return sendSuccess(res, { countries: EAST_AFRICA_CITIES });
}

export function getProvinces(_req: Request, res: Response) {
  return sendSuccess(res, { provinces: RWANDA_PROVINCES });
}

/**
 * Lightweight version stamp used by the client to detect whether its locally
 * cached agencies / routes are still up to date. The client only downloads the
 * full datasets when this stamp changes.
 */
export async function getOfflineVersion(_req: Request, res: Response) {
  try {
    const [agencyStamp, routeStamp, agencyCount, routeCount] = await Promise.all([
      Agency.findOne({ status: 'active' }).sort({ updatedAt: -1 }).select('updatedAt').lean(),
      Route.findOne({ status: 'active' }).sort({ updatedAt: -1 }).select('updatedAt').lean(),
      Agency.countDocuments({ status: 'active' }),
      Route.countDocuments({ status: 'active' }),
    ]);

    return sendSuccess(res, {
      agencies: {
        count: agencyCount,
        maxUpdatedAt: agencyStamp?.updatedAt?.toISOString() ?? null,
      },
      routes: {
        count: routeCount,
        maxUpdatedAt: routeStamp?.updatedAt?.toISOString() ?? null,
      },
    });
  } catch (error: any) {
    return sendSuccess(res, {
      agencies: { count: 0, maxUpdatedAt: null },
      routes: { count: 0, maxUpdatedAt: null },
    });
  }
}
