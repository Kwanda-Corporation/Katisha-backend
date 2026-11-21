import { Response } from 'express';
import { isValidObjectId } from 'mongoose';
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

/**
 * One scope for the list, the unread badge and "mark all read". Previously the
 * badge counted every unread notification in the database for system admins,
 * while the panel showed a different set and could only mark the admin's own
 * notifications read — so the badge stayed at 99 with nothing unread on screen.
 */
function notificationScope(req: AuthRequest): any {
  const role = req.user?.role;
  const targets = [role, 'all'].filter(Boolean);
  return {
    $or: [
      { user: req.user?.userId },
      { type: 'announcement', targetRole: { $in: targets } },
    ],
  };
}

/** Adds the read-state aliases used by the older web and mobile clients. */
function serializeNotification(notification: any, lang: string) {
  const doc = localizeNotification(notification, lang);
  return {
    ...doc,
    id: String(doc._id),
    read: doc.isRead,
    status: doc.isRead ? 'read' : 'unread',
  };
}

export async function getNotifications(req: AuthRequest, res: Response) {
  try {
    const filter = notificationScope(req);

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
    const localized = notifications.map((n) => serializeNotification(n, lang));

    return sendSuccess(res, { notifications: localized, unreadCount, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

export async function markAsRead(req: AuthRequest, res: Response) {
  try {
    const filter = { ...notificationScope(req), isRead: false };
    const result = await Notification.updateMany(filter, { isRead: true });
    const unreadCount = await Notification.countDocuments({ ...notificationScope(req), isRead: false });
    return sendSuccess(res, { modifiedCount: result.modifiedCount, unreadCount }, 'Notifications marked as read');
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** Marks one notification as read (or unread); accepts the legacy status payloads. */
export async function markNotificationAsRead(req: AuthRequest, res: Response) {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) return sendError(res, 'Invalid notification id', 400);

    const requested = req.body?.status ?? req.body?.isRead ?? req.body?.read;
    const isRead =
      requested === undefined
        ? true
        : typeof requested === 'boolean'
          ? requested
          : ['read', 'true', '1'].includes(String(requested).toLowerCase());

    const filter: any = { _id: id, ...notificationScope(req) };

    const notification = await Notification.findOneAndUpdate(filter, { isRead }, { new: true });
    if (!notification) return sendError(res, 'Notification not found', 404);

    return sendSuccess(
      res,
      serializeNotification(notification, req.user?.language || 'en'),
      'Notification marked as read'
    );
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
