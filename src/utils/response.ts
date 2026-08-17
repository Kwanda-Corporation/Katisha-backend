import { Response } from 'express';

export function sendSuccess(res: Response, data: any, message?: string, statusCode = 200) {
  return res.status(statusCode).json({
    ok: true,
    message: message || 'Success',
    data,
  });
}

export function sendError(res: Response, message: string, statusCode = 400, errors?: any) {
  return res.status(statusCode).json({
    ok: false,
    message,
    errors: errors || undefined,
  });
}
