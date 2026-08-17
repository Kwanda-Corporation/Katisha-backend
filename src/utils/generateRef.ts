import { v4 as uuidv4 } from 'uuid';

export function generateReferenceCode(): string {
  const prefix = 'VKD';
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = uuidv4().split('-')[0].toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}

export function generateBookingRef(): string {
  const prefix = 'BOK';
  const timestamp = Date.now().toString(36).toUpperCase().slice(-4);
  const random = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}
