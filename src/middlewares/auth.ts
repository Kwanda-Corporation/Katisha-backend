import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../utils/jwt';
import { sendError } from '../utils/response';
import User from '../models/User';

export interface AuthRequest extends Request {
  user?: {
    userId: string;
    role: string;
    /** Every role granted to the account; authorization checks this. */
    roles: string[];
    email?: string;
    phone?: string;
    agency?: string;
    /** Preferred UI language; used to resolve localized content (e.g. announcements). */
    language?: string;
  };
}

/** Fields the auth middleware needs on every request. */
const AUTH_SELECT = '_id email phone role roles isActive agency language passwordChangedAt';

/**
 * True when the token was minted before the account's last password change, so
 * it belongs to a session that should no longer be trusted.
 *
 * `iat` has one-second resolution, so `passwordChangedAt` is floored to the
 * second when written — without that, a token issued in the same second as the
 * change would compare as "older" than itself and lock the user out of the
 * fresh token they were just handed.
 */
function isStaleToken(decoded: any, user: any): boolean {
  const changedAt = user?.passwordChangedAt;
  if (!changedAt) return false;
  const issuedAtMs = decoded?.iat ? decoded.iat * 1000 : 0;
  return issuedAtMs < new Date(changedAt).getTime();
}

/**
 * Build `req.user` from a freshly-read user document. `roles` is the
 * authoritative list; it falls back to `[role]` for documents written before
 * the multi-role backfill ran.
 */
function toReqUser(user: any, decoded: any): NonNullable<AuthRequest['user']> {
  const roles: string[] = Array.isArray(user.roles) && user.roles.length > 0
    ? user.roles
    : user.role
      ? [user.role]
      : ['user'];

  return {
    userId: user._id.toString(),
    role: user.role,
    roles,
    email: user.email || decoded.email,
    phone: user.phone,
    agency: user.agency?.toString(),
    language: user.language || 'en',
  };
}

export async function authenticate(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return sendError(res, 'Authentication required', 401);
    }

    const token = authHeader.split(' ')[1];
    const decoded = verifyAccessToken(token);

    const user = await User.findById(decoded.userId).select(AUTH_SELECT);
    if (!user || !user.isActive) {
      return sendError(res, 'User not found or inactive', 401);
    }
    if (isStaleToken(decoded, user)) {
      return sendError(res, 'Session expired, please sign in again', 401);
    }

    req.user = toReqUser(user, decoded);

    next();
  } catch (error) {
    return sendError(res, 'Invalid or expired token', 401);
  }
}

export async function optionalAuth(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }

    const token = authHeader.split(' ')[1];
    const decoded = verifyAccessToken(token);

    const user = await User.findById(decoded.userId).select(AUTH_SELECT);
    if (!user || !user.isActive) {
      return next();
    }

    req.user = toReqUser(user, decoded);

    next();
  } catch {
    return next();
  }
}

export function authorize(...roles: string[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return sendError(res, 'Authentication required', 401);
    }

    if (roles.length > 0) {
      // Accept a match on the legacy single role or anywhere in the array, so
      // `roles: ['user', 'promoter']` with `role: 'user'` can open promoter
      // routes.
      const granted = Array.isArray(req.user.roles) && req.user.roles.length > 0
        ? req.user.roles
        : [req.user.role];
      const allowed = roles.includes(req.user.role) || granted.some((r) => roles.includes(r));
      if (!allowed) {
        return sendError(res, 'Insufficient permissions', 403);
      }
    }

    next();
  };
}
