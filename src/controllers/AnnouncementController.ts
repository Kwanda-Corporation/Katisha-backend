import { Response } from 'express';
import { Announcement } from '../models';
import {
  ANNOUNCEMENT_LANGUAGES,
  IAnnouncement,
  LocalizedText,
  missingLanguages,
  toLocalizedText,
} from '../models/Announcement';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../middlewares/auth';

const LANG_LIST = ANNOUNCEMENT_LANGUAGES.join(', ');

/**
 * Public: the announcement currently shown in the website banner. Returns the
 * most recently created active announcement, or null when there is none.
 * The full localized `titles`/`messages` are included so the client can render
 * the text in the visitor's language (and update live on language switch).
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
    const titles: LocalizedText | null = toLocalizedText(req.body.titles);
    const messages: LocalizedText | null = toLocalizedText(req.body.messages);
    if (!titles || !messages) {
      const missing = [
        ...missingLanguages(req.body.titles).map((l) => `title[${l}]`),
        ...missingLanguages(req.body.messages).map((l) => `message[${l}]`),
      ];
      return sendError(
        res,
        `Announcement text is required in all 4 languages (${LANG_LIST}). Missing: ${missing.join(', ')}`,
        400
      );
    }

    const announcement = await Announcement.create({
      title: titles.en,
      message: messages.en,
      titles,
      messages,
      active: req.body.active !== false,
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

    if (req.body.titles !== undefined || req.body.messages !== undefined) {
      const titles = toLocalizedText(req.body.titles);
      const messages = toLocalizedText(req.body.messages);
      if (!titles || !messages) {
        const missing = [
          ...missingLanguages(req.body.titles).map((l) => `title[${l}]`),
          ...missingLanguages(req.body.messages).map((l) => `message[${l}]`),
        ];
        return sendError(
          res,
          `Announcement text is required in all 4 languages (${LANG_LIST}). Missing: ${missing.join(', ')}`,
          400
        );
      }
      updates.titles = titles;
      updates.messages = messages;
      updates.title = titles.en;
      updates.message = messages.en;
    } else {
      // Legacy single-language update: keep the English mirror in sync.
      if (typeof req.body.title === 'string') updates.title = req.body.title.trim();
      if (typeof req.body.message === 'string') updates.message = req.body.message.trim();
    }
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
    const announcement: IAnnouncement | null = await Announcement.findByIdAndDelete(req.params.id);
    if (!announcement) return sendError(res, 'Announcement not found', 404);
    return sendSuccess(res, null, 'Announcement deleted');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
