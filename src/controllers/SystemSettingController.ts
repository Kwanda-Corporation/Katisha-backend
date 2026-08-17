import { Response } from 'express';
import SystemSetting from '../models/SystemSetting';
import { AuthRequest } from '../middlewares/auth';
import { sendSuccess, sendError } from '../utils/response';

export async function getSettings(req: AuthRequest, res: Response) {
  try {
    const settings = await SystemSetting.find();
    const map: Record<string, any> = {};
    settings.forEach(s => { map[s.key] = s.value; });
    return sendSuccess(res, { settings: map });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function updateSetting(req: AuthRequest, res: Response) {
  try {
    const { key, value, description } = req.body;
    if (!key) return sendError(res, 'Key is required');
    const setting = await SystemSetting.findOneAndUpdate(
      { key },
      { value, description },
      { upsert: true, new: true }
    );
    return sendSuccess(res, { setting });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function updateSettings(req: AuthRequest, res: Response) {
  try {
    const { settings } = req.body;
    if (!settings || typeof settings !== 'object') return sendError(res, 'Settings object is required');
    const keys = Object.keys(settings);
    for (const key of keys) {
      await SystemSetting.findOneAndUpdate(
        { key },
        { value: settings[key] },
        { upsert: true, new: true }
      );
    }
    const all = await SystemSetting.find();
    const map: Record<string, any> = {};
    all.forEach(s => { map[s.key] = s.value; });
    return sendSuccess(res, { settings: map });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
