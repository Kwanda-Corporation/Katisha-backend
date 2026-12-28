import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';

export function generateReferenceCode(): string {
  const prefix = 'VKD';
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = uuidv4().split('-')[0].toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}

// Booking reference codes act as bearer tokens for public "track by code"
// endpoints that return passenger details, so the random portion must come
// from a cryptographically secure source — never Math.random().
export function generateBookingRef(): string {
  const prefix = 'BOK';
  const timestamp = Date.now().toString(36).toUpperCase().slice(-4);
  const random = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}

/** Taxi booking reference (e.g. TXI-M9X2K-7F3A1C90). */
export function generateTaxiBookingRef(): string {
  const timestamp = Date.now().toString(36).toUpperCase().slice(-5);
  const random = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `TXI-${timestamp}-${random}`;
}
