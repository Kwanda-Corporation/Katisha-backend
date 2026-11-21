import { Request, Response, NextFunction } from 'express';

const SAFE_STRING_MAX = 500;
const SAFE_PATTERN = /^[a-zA-Z0-9\s\-_.@/]+$/;

function sanitizeString(input: string): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, SAFE_STRING_MAX);
}

function containsNoSQLInjection(value: any): boolean {
  if (typeof value === 'string') {
    return /\$where|\$ne|\$gt|\$lt|\$gte|\$lte|\$in|\$nin|\$regex|\$exists|\$or|\$and|\$not|\$nor/.test(value);
  }
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$')) return true;
      if (containsNoSQLInjection(value[key])) return true;
    }
  }
  return false;
}

export function validateInput(req: Request, res: Response, next: NextFunction) {
  try {
    if (containsNoSQLInjection(req.body) || containsNoSQLInjection(req.query) || containsNoSQLInjection(req.params)) {
      return res.status(400).json({ success: false, message: 'Invalid input detected' });
    }

    if (req.body && typeof req.body === 'object') {
      req.body = sanitizeRequestBody(req.body);
    }

    next();
  } catch (error) {
    return res.status(400).json({ success: false, message: 'Invalid input' });
  }
}

function sanitizeRequestBody(body: any): any {
  if (typeof body === 'string') {
    return sanitizeString(body);
  }
  if (Array.isArray(body)) {
    return body.map(sanitizeRequestBody);
  }
  if (typeof body === 'object' && body !== null) {
    const sanitized: any = {};
    for (const [key, value] of Object.entries(body)) {
      if (typeof key === 'string' && !key.startsWith('$')) {
        sanitized[key] = sanitizeRequestBody(value);
      }
    }
    return sanitized;
  }
  return body;
}

export function sanitizeReferenceCode(req: Request, res: Response, next: NextFunction) {
  const code = req.params.referenceCode;
  // Booking references are generated as BOK-XXXX-XXXXXXXX (and legacy
  // VKD-... codes), so hyphens are part of the canonical format. The old
  // alphanumeric-only check rejected every real reference with HTTP 400,
  // which left clients polling "processing" forever.
  if (
    code &&
    (code.length < 6 ||
      code.length > 32 ||
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/i.test(code))
  ) {
    return res.status(400).json({ success: false, message: 'Invalid reference code format' });
  }
  next();
}

export function sanitizeIdParam(req: Request, res: Response, next: NextFunction) {
  const id = req.params.id;
  if (id && !/^[a-f0-9]{24}$/i.test(id)) {
    return res.status(400).json({ success: false, message: 'Invalid ID format' });
  }
  next();
}
