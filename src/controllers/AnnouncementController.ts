import { Response } from 'express';
import { Announcement } from '../models';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../middlewares/auth';

/**
 * Public: the announcement currently shown in the website banner. Returns the
 * most recently created active announcement, or null when there is none.
 */
export async function getActiveAnnouncement(_req: AuthRequest, res: Response) {
  try {
    const announcement = await Announcement.findOne({ active: true }).sort({ createdAt: -1 });
    return sendSuccess(res, { announcement: announcement || null });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function listAnnouncements(_req: AuthRequest, res: Response) {
  try {
    const announcements = await Announcement.find().sort({ createdAt: -1 }).limit(50);
    return sendSuccess(res, { announcements });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function createAnnouncement(req: AuthRequest, res: Response) {
  try {
    const { title, message, active } = req.body;
    if (!title?.trim() || !message?.trim()) {
      return sendError(res, 'Title and message are required');
    }
    const announcement = await Announcement.create({
      title: title.trim(),
      message: message.trim(),
      active: active !== false,
      createdBy: req.user?.userId,
    });
    return sendSuccess(res, { announcement }, 'Announcement published', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function updateAnnouncement(req: AuthRequest, res: Response) {
  try {
    const updates: Record<string, any> = {};
    if (typeof req.body.title === 'string') updates.title = req.body.title.trim();
    if (typeof req.body.message === 'string') updates.message = req.body.message.trim();
    if (typeof req.body.active === 'boolean') updates.active = req.body.active;

    const announcement = await Announcement.findByIdAndUpdate(req.params.id, updates, { new: true });
    if (!announcement) return sendError(res, 'Announcement not found', 404);
    return sendSuccess(res, { announcement }, 'Announcement updated');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function deleteAnnouncement(req: AuthRequest, res: Response) {
  try {
    const announcement = await Announcement.findByIdAndDelete(req.params.id);
    if (!announcement) return sendError(res, 'Announcement not found', 404);
    return sendSuccess(res, null, 'Announcement deleted');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
