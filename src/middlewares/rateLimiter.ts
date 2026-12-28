import rateLimit from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';

const noopLimiter = (_req: Request, _res: Response, next: NextFunction) => next();

// Jest sets NODE_ENV=test, but `config/env` loads `.env` with `override: true`
// and this machine's `.env` pins NODE_ENV=development, so the env var alone let
// the real limiters run during tests (the 4th registration in a suite got a
// 429). JEST_WORKER_ID is set by Jest and cannot be clobbered by dotenv.
const isTest =
  process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID !== undefined;

export const loginLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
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

/**
 * Guards authenticated password changes. The endpoint already requires the
 * current password, so this only bounds how fast an attacker holding a session
 * token can cycle guesses. Failed attempts count against the budget.
 */
export const changePasswordLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many password change attempts. Try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const trackClickLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { success: false, message: 'Too many requests' },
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

export const mobilePayLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { ok: false, message: 'Too many mobile money attempts. Please wait a little and try again.' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const driverApplyLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 15,
  message: { ok: false, message: 'Too many driver application attempts. Try again in an hour.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Local development can raise the global API budget (e.g. a phone using the
// same IP as the demo heartbeat/seeding scripts). Production keeps 100/min.
const envPositiveInt = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

export const apiLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 60 * 1000,
  max: envPositiveInt('API_RATE_LIMIT_MAX', 100),
  message: { success: false, message: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Guards the manual payout endpoint. This is not just abuse protection — it is
 * what makes the payout PIN non-brute-forceable. Failed attempts are counted
 * (no skipSuccessfulRequests) so a wrong PIN burns budget too.
 */
export const payoutLimiter = isTest ? noopLimiter : rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many payout attempts. Locked out for 15 minutes — contact an administrator if this was not you.' },
  standardHeaders: true,
  legacyHeaders: false,
});
