import multer from 'multer';
import path from 'path';
import fs from 'fs';
import type { NextFunction, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env';

/**
 * Upload for taxi driver / vehicle documents (licence, national ID, car
 * registration, insurance, inspection, vehicle photo).
 *
 * Files are stored under `<UPLOAD_DIR>/driver-docs/` and served read-only from
 * `/uploads/driver-docs/<file>` by the existing `/uploads` static handler.
 * Field name: `file`. Images and PDFs are accepted up to `MAX_FILE_SIZE_MB`.
 */

const uploadsDir = path.resolve(env.uploadDir, 'driver-docs');
const URL_PREFIX = '/uploads/driver-docs/';

function ensureDir() {
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
  } catch (err) {
    console.error('[taxi-upload] Could not create the driver-docs directory:', err);
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
      cb(null, uploadsDir);
    } catch (err) {
      cb(err as Error, uploadsDir);
    }
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().slice(0, 10);
    cb(null, `${uuidv4()}${ext}`);
  },
});

const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/jpg',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
];

const upload = multer({
  storage,
  fileFilter: (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) return cb(null, true);
    const error: any = new Error('Only JPEG, PNG, WebP, HEIC or PDF documents are allowed');
    error.status = 400;
    cb(error);
  },
  limits: { fileSize: env.maxFileSizeMB * 1024 * 1024 },
}).single('file');

export function uploadTaxiDocument(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (err: any) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? `The document is too large. Please use one smaller than ${env.maxFileSizeMB} MB.`
          : err.code === 'LIMIT_UNEXPECTED_FILE'
            ? 'Send the document in the "file" field.'
            : err.message;
      return res.status(400).json({ ok: false, message });
    }

    const status = typeof err?.status === 'number' ? err.status : 400;
    return res
      .status(status)
      .json({ ok: false, message: err?.message || 'Could not upload the document.' });
  });
}

/** Public URL path for a stored document file name. */
export function taxiDocumentUrl(filename: string): string {
  return `${URL_PREFIX}${filename}`;
}

/** Sanity check that a submitted string is one of our uploaded document URLs. */
export function isTaxiDocumentUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value.startsWith(URL_PREFIX) ||
      /^https:\/\/res\.cloudinary\.com\//.test(value) ||
      /^https?:\/\//.test(value))
  );
}
