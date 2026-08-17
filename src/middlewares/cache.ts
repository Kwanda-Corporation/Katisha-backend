import { Request, Response, NextFunction } from 'express';

/**
 * Allows the browser / service worker to cache public, infrequently-changing
 * data locally so the site can be used without an internet connection.
 * short max-age keeps it fresh online; stale-while-revalidate makes offline
 * reads possible.
 */
export function publicCache(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=86400');
  next();
}
