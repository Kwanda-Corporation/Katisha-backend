import sharp from 'sharp';
import QRCode from 'qrcode';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { env } from '../config/env';

interface TicketGenerationResult {
  watermarkPath: string;
  qrDataUrl: string;
  hash: string;
}

export async function generateSecureTicket(
  originalImagePath: string,
  bookingRef: string,
  identifier: string,
  seatNumbers?: string[]
): Promise<TicketGenerationResult> {
  const uploadsDir = path.resolve(env.uploadDir, 'tickets');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  const qrDataUrl = await QRCode.toDataURL(bookingRef, {
    errorCorrectionLevel: 'H',
    margin: 2,
    width: 300,
  });

  const qrBuffer = Buffer.from(qrDataUrl.split(',')[1], 'base64');

  const original = sharp(originalImagePath);
  const metadata = await original.metadata();
  const imgWidth = metadata.width || 800;
  const imgHeight = metadata.height || 600;

  const watermarkText = `Katisha Ticket • ${bookingRef} • ${new Date().toISOString().split('T')[0]}`;
  const svgText = watermarkText.replace(/&/g, '&amp;');
  const fontSize = Math.max(12, Math.min(18, Math.round(imgWidth / 30)));
  const watermarkSvg = Buffer.from(`
    <svg width="${imgWidth}" height="${imgHeight}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="watermark" patternUnits="userSpaceOnUse" width="${Math.min(300, imgWidth)}" height="${Math.min(300, imgHeight)}" patternTransform="rotate(-30)">
          <text x="50" y="100" fill="rgba(29,78,216,0.15)" font-family="Arial" font-size="${fontSize}" font-weight="bold">
            ${svgText}
          </text>
          <text x="50" y="180" fill="rgba(29,78,216,0.10)" font-family="Arial" font-size="${Math.max(10, fontSize - 4)}">
            Katisha Ticket
          </text>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#watermark)"/>
    </svg>
  `);

  const qrSize = Math.min(180, Math.round(Math.min(imgWidth, imgHeight) * 0.25));
  const qrOverlay = await sharp(qrBuffer)
    .resize(qrSize, qrSize)
    .png()
    .toBuffer();

  const watermarkFileName = `wm-${bookingRef}-${Date.now()}.png`;
  const watermarkPath = path.join(uploadsDir, watermarkFileName);

  const qrMargin = 20;
  const qrX = Math.max(0, imgWidth - qrSize - qrMargin);
  const qrY = Math.max(0, imgHeight - qrSize - qrMargin);

  const seatLabel = seatNumbers && seatNumbers.length > 0
    ? `${seatNumbers.length} Seat${seatNumbers.length > 1 ? 's' : ''}: ${seatNumbers.join(', ')}`
    : '';

  const seatLabelSvg = seatLabel ? Buffer.from(`
    <svg width="${imgWidth}" height="${imgHeight}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="15" width="${Math.min(seatLabel.length * 10 + 24, imgWidth)}" height="26" rx="4" fill="rgba(29,78,216,0.85)"/>
      <text x="12" y="32" fill="#fff" font-family="Arial, sans-serif" font-size="12" font-weight="bold">${seatLabel.replace(/&/g, '&amp;')}</text>
    </svg>
  `) : null;

  const composites: any[] = [
    { input: watermarkSvg, top: 0, left: 0, blend: 'over' },
    { input: qrOverlay, top: qrY, left: qrX },
  ];

  if (seatLabelSvg) {
    composites.push({ input: seatLabelSvg, top: 0, left: 0 });
  }

  await sharp(originalImagePath)
    .composite(composites)
    .jpeg({ quality: 92 })
    .toFile(watermarkPath);

  const imageBuffer = fs.readFileSync(watermarkPath);
  const hash = crypto
    .createHash('sha256')
    .update(imageBuffer)
    .update(identifier)
    .digest('hex');

  return {
    watermarkPath: `/uploads/tickets/${watermarkFileName}`,
    qrDataUrl,
    hash,
  };
}

export function verifyTicketIntegrity(
  imagePath: string,
  expectedHash: string,
  identifier: string
): boolean {
  try {
    const fullPath = path.resolve(env.uploadDir, 'tickets', path.basename(imagePath));
    if (!fs.existsSync(fullPath)) return false;

    const imageBuffer = fs.readFileSync(fullPath);
    const computedHash = crypto
      .createHash('sha256')
      .update(imageBuffer)
      .update(identifier)
      .digest('hex');

    return computedHash === expectedHash;
  } catch {
    return false;
  }
}
