import { v2 as cloudinary } from 'cloudinary';
import path from 'path';
import fs from 'fs';
import { env } from '../config/env';

let configured = false;

export function initCloudinary() {
  if (env.cloudinary.cloudName && env.cloudinary.apiKey && env.cloudinary.apiSecret) {
    cloudinary.config({
      cloud_name: env.cloudinary.cloudName,
      api_key: env.cloudinary.apiKey,
      api_secret: env.cloudinary.apiSecret,
    });
    configured = true;
    console.log('[Cloudinary] Configured');
  } else {
    console.log('[Cloudinary] Not configured — using local storage fallback');
  }
}

/**
 * Persist the bytes locally and return the public path served by `/uploads`.
 * Used both when Cloudinary is not configured and as a fallback when a
 * Cloudinary upload fails, so a provider outage can never make an agent's
 * ticket-proof submission fail.
 */
async function saveLocally(buffer: Buffer, filename: string): Promise<string> {
  const uploadsDir = path.resolve(env.uploadDir, 'tickets');
  await fs.promises.mkdir(uploadsDir, { recursive: true });
  await fs.promises.writeFile(path.join(uploadsDir, filename), buffer);
  return `/uploads/tickets/${filename}`;
}

export async function uploadImage(filePath: string): Promise<string> {
  const localUrl = `/uploads/tickets/${path.basename(filePath)}`;
  if (configured) {
    try {
      const result = await cloudinary.uploader.upload(filePath, {
        folder: 'vuduka/tickets',
        resource_type: 'image',
      });
      return result.secure_url;
    } catch (err) {
      // The file is already on disk (multer wrote it), so serve it locally
      // instead of failing the whole request with a 500.
      console.error('[Cloudinary] Upload failed, serving the local copy instead:', err);
    }
  }
  return localUrl;
}

export async function uploadBuffer(buffer: Buffer, filename: string, folder = 'vuduka/tickets'): Promise<string> {
  if (configured) {
    try {
      return await new Promise<string>((resolve, reject) => {
        cloudinary.uploader.upload_stream(
          { folder, resource_type: 'image', public_id: filename.replace(/\.[^.]+$/, '') },
          (error, result) => {
            if (error) return reject(error);
            resolve(result!.secure_url);
          }
        ).end(buffer);
      });
    } catch (err) {
      console.error('[Cloudinary] Buffer upload failed, storing locally instead:', err);
    }
  }

  // Local fallback: actually persist the bytes. Without this the generated
  // ticket/receipt URL pointed at a file that was never written.
  return saveLocally(buffer, filename);
}

export async function deleteImage(publicId: string) {
  if (configured) {
    await cloudinary.uploader.destroy(publicId);
  }
}
