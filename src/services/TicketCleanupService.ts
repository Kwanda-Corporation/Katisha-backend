import Booking from '../models/Booking';
import Ticket from '../models/Ticket';
import { deleteImage } from './CloudinaryService';
import path from 'path';
import fs from 'fs';
import { env } from '../config/env';

export async function cleanupExpiredTickets() {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 2);

  try {
    const expiredBookings = await Booking.find({
      travelDate: { $lte: cutoff },
      status: 'confirmed',
      ticketImage: { $ne: null, $exists: true },
    }).lean();

    let deleted = 0;
    for (const booking of expiredBookings) {
      try {
        const ticket = await Ticket.findOne({ booking: booking._id });
        if (ticket) {
          for (const url of [ticket.imageUrl, ticket.watermarkUrl]) {
            if (!url) continue;
            if (url.includes('res.cloudinary.com')) {
              const segments = url.split('/');
              const publicIdIndex = segments.indexOf('upload');
              if (publicIdIndex !== -1 && publicIdIndex + 2 < segments.length) {
                const publicId = segments.slice(publicIdIndex + 2).join('/').replace(/\.[^.]+$/, '');
                await deleteImage(publicId);
              }
            } else {
              const localPath = path.resolve(env.uploadDir, 'tickets', path.basename(url));
              if (fs.existsSync(localPath)) {
                fs.unlinkSync(localPath);
              }
            }
          }
          await Ticket.deleteOne({ _id: ticket._id });
        }

        const watermarkPath = booking.ticketImage;
        if (watermarkPath && !watermarkPath.includes('res.cloudinary.com')) {
          const localWmPath = path.resolve(env.uploadDir, 'tickets', path.basename(watermarkPath));
          if (fs.existsSync(localWmPath)) {
            fs.unlinkSync(localWmPath);
          }
        }

        await Booking.updateOne(
          { _id: booking._id },
          { $set: { ticketImage: null, ticketHash: null } }
        );

        deleted++;
      } catch (err) {
        console.error(`[Cleanup] Failed to clean booking ${booking._id}:`, err);
      }
    }

    if (deleted > 0) {
      console.log(`[Cleanup] Deleted ${deleted} expired ticket(s)`);
    }
  } catch (err) {
    console.error('[Cleanup] Error during ticket cleanup:', err);
  }
}

let intervalId: ReturnType<typeof setInterval> | null = null;

export function startTicketCleanup(intervalMs: number = 60 * 60 * 1000) {
  if (intervalId) return;
  console.log(`[Cleanup] Starting ticket cleanup every ${intervalMs / 60000} minutes`);
  cleanupExpiredTickets();
  intervalId = setInterval(cleanupExpiredTickets, intervalMs);
}

export function stopTicketCleanup() {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
  }
}
