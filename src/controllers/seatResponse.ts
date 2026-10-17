import { Response } from 'express';
import { sendError } from '../utils/response';
import { SeatConflictError, SeatError } from '../services/SeatService';

/**
 * Maps the two expected seat failure types to their HTTP semantics. Everything
 * else falls through to a generic 500 so unexpected errors stay opaque.
 */
export function handleSeatError(res: Response, err: any) {
  if (err instanceof SeatConflictError) {
    return res.status(409).json({
      ok: false,
      message: err.message,
      errors: { seats: err.seats },
      alreadyTaken: err.seats,
    });
  }
  if (err instanceof SeatError) {
    return sendError(res, err.message, err.status);
  }
  console.error('[Seat] Unexpected error:', err);
  return sendError(res, 'Seat operation failed', 500);
}

export function parseSeatNumbers(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  if (typeof raw === 'string') return raw.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}
