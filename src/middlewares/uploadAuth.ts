import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../utils/jwt';
import { sendError } from '../utils/response';

export function optionalAuthForUploads(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const referer = req.headers.referer || '';

  // Allow requests from the same origin (frontend)
  if (referer && (referer.includes('/dashboard/') || referer.includes('/bookings/'))) {
    return next();
  }

  // Allow if there's a valid token
  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const token = authHeader.split(' ')[1];
      verifyAccessToken(token);
      return next();
    } catch {
      // Token invalid, continue to check other conditions
    }
  }

  // Block direct access to uploads without proper referer or token
  return sendError(res, 'Access denied', 403);
}
