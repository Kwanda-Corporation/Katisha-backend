import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../utils/jwt';
import { sendError } from '../utils/response';
import User from '../models/User';

export interface AuthRequest extends Request {
  user?: {
    userId: string;
    role: string;
    email?: string;
    phone?: string;
    agency?: string;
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

    const user = await User.findById(decoded.userId).select('_id email phone role isActive agency');
    if (!user || !user.isActive) {
      return sendError(res, 'User not found or inactive', 401);
    }

    req.user = {
      userId: decoded.userId,
      role: user.role,
      email: user.email || decoded.email,
      phone: user.phone,
      agency: user.agency?.toString(),
    };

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

    const user = await User.findById(decoded.userId).select('_id email phone role isActive agency');
    if (!user || !user.isActive) {
      return next();
    }

    req.user = {
      userId: decoded.userId,
      role: user.role,
      email: user.email || decoded.email,
      phone: user.phone,
      agency: user.agency?.toString(),
    };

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

    if (roles.length > 0 && !roles.includes(req.user.role)) {
      return sendError(res, 'Insufficient permissions', 403);
    }

    next();
  };
}
