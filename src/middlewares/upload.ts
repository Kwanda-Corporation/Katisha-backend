import multer from 'multer';
import path from 'path';
import fs from 'fs';
import type { NextFunction, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env';

/**
 * Absolute destination for uploaded proof photos. `env.uploadDir` is relative
 * to the process working directory, so resolving it here keeps the write path
 * in sync with the `/uploads` static handler.
 */
const uploadsDir = path.resolve(env.uploadDir, 'tickets');

/**
 * The tickets directory is created lazily by Docker volumes and does not exist
 * in a fresh container (the named volume mounts over the image's `uploads`
 * folder). Multer's disk storage does not create directories, so without this
 * every upload failed with ENOENT and Express answered with a bare
 * "Internal Server Error" page.
 */
function ensureUploadsDir() {
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
  } catch (err) {
    console.error('[upload] Could not create the tickets upload directory:', err);
  }
}
ensureUploadsDir();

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
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${uuidv4()}${ext}`);
  },
});

const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/jpg',
  'image/webp',
  'image/heic',
  'image/heif',
];

const fileFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    const error: any = new Error(
      'Only JPEG, PNG, WebP or HEIC photos are allowed'
    );
    error.status = 400;
    cb(error);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: env.maxFileSizeMB * 1024 * 1024 },
}).single('ticketImage');

/**
 * Express middleware wrapper around multer that turns upload failures into a
 * JSON response the mobile app can display, instead of letting the error fall
 * through to Express's default HTML 500 page.
 */
export function uploadTicketImage(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (err: any) => {
    if (!err) return next();

    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? `The photo is too large. Please use one smaller than ${env.maxFileSizeMB} MB.`
          : err.code === 'LIMIT_UNEXPECTED_FILE'
            ? 'The photo must be sent in the "ticketImage" field.'
            : err.message;
      return res.status(400).json({ ok: false, message });
    }

    // Storage-level failures (disk full, permissions, read-only volume) are
    // server-side problems, not user mistakes.
    if (err && ['ENOENT', 'EACCES', 'EROFS', 'ENOSPC'].includes(err.code)) {
      console.error('[upload] Could not store the uploaded photo:', err);
      return res.status(500).json({
        ok: false,
        message: 'The server could not store the photo. Please try again.',
      });
    }

    const status = typeof err?.status === 'number' ? err.status : 400;
    return res.status(status).json({
      ok: false,
      message: err?.message || 'Could not upload the photo. Please try again.',
    });
  });
}
