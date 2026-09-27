import rateLimit from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';

const noopLimiter = (_req: Request, _res: Response, next: NextFunction) => next();

const isTest = process.env.NODE_ENV === 'test';

export const loginLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'Too many login attempts. Try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
});

export const registerLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  message: { success: false, message: 'Too many registration attempts. Try again in an hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const forgotPasswordLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  message: { success: false, message: 'Too many requests. Try again in an hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const sitemapRateLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 100,
  message: { success: false, message: 'Too many sitemap requests. Try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const apiLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  message: { success: false, message: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});
