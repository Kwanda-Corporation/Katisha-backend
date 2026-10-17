import { Response } from 'express';
import Notification from '../models/Notification';
import User from '../models/User';
import { ANNOUNCEMENT_LANGUAGES, LocalizedText, missingLanguages, toLocalizedText } from '../models/Announcement';
import { sendSuccess, sendError } from '../utils/response';
import { AuthRequest } from '../middlewares/auth';

const LANG_LIST = ANNOUNCEMENT_LANGUAGES.join(', ');

/** Rewrites an announcement notification's title/message into the reader's language. */
function localizeNotification(notification: any, lang: string) {
  const doc = typeof notification.toObject === 'function' ? notification.toObject() : notification;
  if (doc.type === 'announcement' && doc.titles) {
    const titles = doc.titles as Partial<LocalizedText>;
    const messages = doc.messages as Partial<LocalizedText> | undefined;
    doc.title = titles[lang as keyof LocalizedText]?.trim() || titles.en || doc.title;
    doc.message = messages?.[lang as keyof LocalizedText]?.trim() || messages?.en || doc.message;
  }
  return doc;
}

export async function getNotifications(req: AuthRequest, res: Response) {
  try {
    const filter: any = {};

    if (req.user?.role !== 'system_admin') {
      filter.user = req.user?.userId;
    }

    if (req.user?.role === 'agency_admin') {
      filter.$or = [
        { user: req.user?.userId },
        { type: 'announcement', targetRole: 'agency_admin' },
      ];
    }

    if (req.user?.role === 'agent') {
      filter.$or = [
        { user: req.user?.userId },
        { type: 'announcement', targetRole: 'agent' },
      ];
    }

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
    const skip = (page - 1) * limit;

    const total = await Notification.countDocuments(filter);
    const notifications = await Notification.find(filter)
      .populate('booking', 'referenceCode')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    const unreadCount = await Notification.countDocuments({ ...filter, isRead: false });

    const lang = req.user?.language || 'en';
    const localized = notifications.map((n) => localizeNotification(n, lang));

    return sendSuccess(res, { notifications: localized, unreadCount, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function markAsRead(req: AuthRequest, res: Response) {
  try {
    await Notification.updateMany(
      { user: req.user?.userId, isRead: false },
      { isRead: true }
    );
    return sendSuccess(res, null, 'Notifications marked as read');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function deleteNotification(req: AuthRequest, res: Response) {
  try {
    const result = await Notification.findOneAndDelete({
      _id: req.params.id,
      // Allow removal when the notification belongs to the user, or is a
      // platform-wide announcement the user can dismiss from their own list.
      ...(req.user?.role !== 'system_admin'
        ? {
            $and: [
              {
                $or: [
                  { user: req.user?.userId },
                  { type: 'announcement' },
                ],
              },
            ],
          }
        : {}),
    });

    if (!result) return sendError(res, 'Notification not found', 404);

    return sendSuccess(res, { id: result._id }, 'Notification removed');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function createAnnouncement(req: AuthRequest, res: Response) {
  try {
    const { title, message, targetRole } = req.body;

    // Localized announcements must carry all 4 languages; the legacy single-copy
    // payload is still accepted for non-announcement notifications.
    const hasLocalized = req.body.titles !== undefined || req.body.messages !== undefined;
    let titles: LocalizedText | null = null;
    let messages: LocalizedText | null = null;
    if (hasLocalized) {
      titles = toLocalizedText(req.body.titles);
      messages = toLocalizedText(req.body.messages);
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
    }

    const resolvedTitle = titles?.en || title;
    const resolvedMessage = messages?.en || message;
    if (!resolvedTitle || !resolvedMessage) return sendError(res, 'Title and message are required');

    const users = await User.find({ role: targetRole || { $in: ['agency_admin', 'agent'] } });
    const notifications = users.map(u => ({
      user: u._id,
      type: 'announcement' as const,
      title: resolvedTitle,
      message: resolvedMessage,
      ...(titles && messages ? { titles, messages } : {}),
      targetRole: targetRole || 'all',
    }));

    await Notification.insertMany(notifications);

    return sendSuccess(res, { count: notifications.length }, 'Announcement sent', 201);
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}
