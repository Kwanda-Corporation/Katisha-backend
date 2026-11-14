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

export async function uploadImage(filePath: string): Promise<string> {
  if (configured) {
    const result = await cloudinary.uploader.upload(filePath, {
      folder: 'vuduka/tickets',
      resource_type: 'image',
    });
    return result.secure_url;
  }
  return `/uploads/tickets/${path.basename(filePath)}`;
}

export async function uploadBuffer(buffer: Buffer, filename: string, folder = 'vuduka/tickets'): Promise<string> {
  if (configured) {
    return new Promise<string>((resolve, reject) => {
      cloudinary.uploader.upload_stream(
        { folder, resource_type: 'image', public_id: filename.replace(/\.[^.]+$/, '') },
        (error, result) => {
          if (error) return reject(error);
          resolve(result!.secure_url);
        }
      ).end(buffer);
    });
  }

  // Local fallback: actually persist the bytes. Without this the generated
  // ticket/receipt URL pointed at a file that was never written.
  const uploadsDir = path.resolve(env.uploadDir, 'tickets');
  await fs.promises.mkdir(uploadsDir, { recursive: true });
  await fs.promises.writeFile(path.join(uploadsDir, filename), buffer);
  return `/uploads/tickets/${filename}`;
}

export async function deleteImage(publicId: string) {
  if (configured) {
    await cloudinary.uploader.destroy(publicId);
  }
}
