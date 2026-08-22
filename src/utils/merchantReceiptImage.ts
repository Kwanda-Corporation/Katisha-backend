import sharp from 'sharp';
import crypto from 'crypto';

export interface MerchantReceiptData {
  referenceCode: string;
  origin: string;
  destination: string;
  travelDate: string;
  travelTime: string;
  seats: number;
  totalAmount: number;
  passengerName?: string;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function formatDate(d: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  if (!m) return d;
  const mo = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'][parseInt(m[2], 10) - 1] || m[2];
  return `${m[3]} ${mo} ${m[1]}`;
}

function formatTime(t: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
  if (!m) return t;
  let h = parseInt(m[1], 10);
  const min = m[2];
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${min} ${ap}`;
}

const FONT = "Inter, 'Helvetica Neue', Helvetica, Arial, 'Liberation Sans', 'FreeSans', 'DejaVu Sans', sans-serif";
const MONO = "'Liberation Mono', 'Courier New', monospace";

export async function generateMerchantReceiptImage(data: MerchantReceiptData): Promise<{ buffer: Buffer; hash: string }> {
  const W = 1080;
  const H = 1440;
  const CX = W / 2;
  const PADDING = 80;
  const INNER_W = W - PADDING * 2;

  const ORANGE = '#D97706';
  const ORANGE_DARK = '#B45309';
  const ORANGE_LIGHT = '#FEF3C7';
  const ORANGE_BG = '#FFFBEB';
  const INK = '#111111';
  const MUTED = '#78716C';
  const WHITE = '#FFFFFF';
  const DIVIDER = '#E7E5E4';

  const refCode = escapeXml(data.referenceCode).toUpperCase();
  const origin = escapeXml(data.origin.trim().toUpperCase()).slice(0, 14);
  const destination = escapeXml(data.destination.trim().toUpperCase()).slice(0, 14);
  const passenger = escapeXml((data.passengerName || 'Passenger')).slice(0, 24);
  const departure = escapeXml(formatTime(data.travelTime));
  const dateShort = escapeXml(formatDate(data.travelDate));
  const seatValue = `${data.seats} Seat${data.seats > 1 ? 's' : ''}`;
  const amt = (data.totalAmount?.toLocaleString() || '0') + ' RWF';

  const msgLines = [
    'We are checking your payment.',
    'You will receive your ticket',
    'once the payment is verified',
    'by our team.',
  ];

  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <filter id="shadow" x="-10%" y="-5%" width="120%" height="115%">
      <feDropShadow dx="0" dy="6" stdDeviation="12" flood-color="#000000" flood-opacity="0.08"/>
    </filter>
  </defs>

  <!-- Background -->
  <rect width="${W}" height="${H}" fill="${ORANGE_BG}"/>

  <!-- ORANGE HEADER -->
  <rect x="0" y="0" width="${W}" height="400" fill="${ORANGE}"/>

  <!-- KATISHA wordmark -->
  <text x="${CX}" y="88" text-anchor="middle" fill="${WHITE}" font-family="${FONT}" font-size="52" font-weight="bold" letter-spacing="12">KATISHA</text>

  <!-- Tagline -->
  <text x="${CX}" y="126" text-anchor="middle" fill="rgba(255,255,255,0.8)" font-family="${FONT}" font-size="22">Your trusted travel partner</text>

  <!-- Clock badge -->
  <circle cx="${CX}" cy="225" r="62" fill="${WHITE}"/>
  <circle cx="${CX}" cy="225" r="48" fill="none" stroke="${ORANGE}" stroke-width="6"/>
  <line x1="${CX}" y1="225" x2="${CX}" y2="203" stroke="${ORANGE_DARK}" stroke-width="5" stroke-linecap="round"/>
  <line x1="${CX}" y1="225" x2="${CX + 22}" y2="225" stroke="${ORANGE_DARK}" stroke-width="5" stroke-linecap="round"/>
  <circle cx="${CX}" cy="225" r="4" fill="${ORANGE_DARK}"/>

  <!-- Title -->
  <text x="${CX}" y="330" text-anchor="middle" fill="${WHITE}" font-family="${FONT}" font-size="42" font-weight="bold">PAYMENT UNDER REVIEW</text>
  <text x="${CX}" y="372" text-anchor="middle" fill="rgba(255,255,255,0.9)" font-family="${FONT}" font-size="24">We are verifying your payment</text>

  <!-- WHITE CARD -->
  <rect x="${PADDING - 10}" y="430" width="${INNER_W + 20}" height="560" rx="24" fill="${WHITE}" filter="url(#shadow)"/>

  <!-- Reference code badge -->
  <rect x="${(W - (refCode.length * 16 + 56)) / 2}" y="468" width="${refCode.length * 16 + 56}" height="48" rx="24" fill="${ORANGE_LIGHT}"/>
  <text x="${CX}" y="500" text-anchor="middle" fill="${ORANGE_DARK}" font-family="${MONO}" font-size="26" font-weight="bold">${refCode}</text>

  <!-- Divider 1 -->
  <line x1="${PADDING + 40}" y1="552" x2="${W - PADDING - 40}" y2="552" stroke="${DIVIDER}" stroke-width="2" stroke-dasharray="6 10" stroke-linecap="round"/>

  <!-- Row 1: Route + Travel Date -->
  <text x="${PADDING + 50}" y="596" fill="${MUTED}" font-family="${FONT}" font-size="20" font-weight="bold" letter-spacing="3">ROUTE</text>
  <text x="${W - PADDING - 50}" y="596" text-anchor="end" fill="${MUTED}" font-family="${FONT}" font-size="20" font-weight="bold" letter-spacing="3">TRAVEL DATE</text>
  <text x="${PADDING + 50}" y="634" fill="${INK}" font-family="${FONT}" font-size="32" font-weight="bold">${origin}  →  ${destination}</text>
  <text x="${W - PADDING - 50}" y="634" text-anchor="end" fill="${INK}" font-family="${FONT}" font-size="32" font-weight="bold">${dateShort}</text>

  <!-- Row 2: Departure + Seats -->
  <text x="${PADDING + 50}" y="692" fill="${MUTED}" font-family="${FONT}" font-size="20" font-weight="bold" letter-spacing="3">DEPARTURE</text>
  <text x="${W - PADDING - 50}" y="692" text-anchor="end" fill="${MUTED}" font-family="${FONT}" font-size="20" font-weight="bold" letter-spacing="3">SEATS</text>
  <text x="${PADDING + 50}" y="730" fill="${INK}" font-family="${FONT}" font-size="32" font-weight="bold">${departure}</text>
  <text x="${W - PADDING - 50}" y="730" text-anchor="end" fill="${INK}" font-family="${FONT}" font-size="32" font-weight="bold">${seatValue}</text>

  <!-- Divider 2 -->
  <line x1="${PADDING + 40}" y1="782" x2="${W - PADDING - 40}" y2="782" stroke="${DIVIDER}" stroke-width="2" stroke-dasharray="6 10" stroke-linecap="round"/>

  <!-- Row 3: Passenger -->
  <text x="${PADDING + 50}" y="826" fill="${MUTED}" font-family="${FONT}" font-size="20" font-weight="bold" letter-spacing="3">PASSENGER</text>
  <text x="${PADDING + 50}" y="862" fill="${INK}" font-family="${FONT}" font-size="28" font-weight="bold">${passenger}</text>

  <!-- Row 4: Amount -->
  <text x="${PADDING + 50}" y="910" fill="${MUTED}" font-family="${FONT}" font-size="20" font-weight="bold" letter-spacing="3">AMOUNT PAID</text>
  <text x="${PADDING + 50}" y="956" fill="${ORANGE_DARK}" font-family="${FONT}" font-size="38" font-weight="bold">${amt}</text>

  <!-- MESSAGE BOX -->
  <rect x="${PADDING}" y="1040" width="${INNER_W}" height="150" rx="18" fill="${ORANGE_LIGHT}"/>
  <rect x="${PADDING}" y="1040" width="8" height="150" rx="4" fill="${ORANGE}"/>
  <text x="${CX}" y="1080" text-anchor="middle" fill="${ORANGE_DARK}" font-family="${FONT}" font-size="24" font-weight="bold">${msgLines[0]}</text>
  <text x="${CX}" y="1112" text-anchor="middle" fill="${ORANGE_DARK}" font-family="${FONT}" font-size="24" font-weight="bold">${msgLines[1]}</text>
  <text x="${CX}" y="1144" text-anchor="middle" fill="${ORANGE_DARK}" font-family="${FONT}" font-size="24" font-weight="bold">${msgLines[2]}</text>
  <text x="${CX}" y="1176" text-anchor="middle" fill="${ORANGE_DARK}" font-family="${FONT}" font-size="24" font-weight="bold">${msgLines[3]}</text>

  <!-- CONTACTS FOOTER -->
  <text x="${CX}" y="1252" text-anchor="middle" fill="${MUTED}" font-family="${FONT}" font-size="20" font-weight="bold" letter-spacing="2">NEED HELP? CONTACT US</text>
  <text x="${CX}" y="1290" text-anchor="middle" fill="${INK}" font-family="${FONT}" font-size="22">+250 793 216 191  ·  +250 722 829 315</text>
  <text x="${CX}" y="1322" text-anchor="middle" fill="${MUTED}" font-family="${FONT}" font-size="20">support@katisha.today  ·  katisha.today</text>

  <!-- Bottom branding -->
  <text x="${CX}" y="1395" text-anchor="middle" fill="#D6D3D1" font-family="${FONT}" font-size="18" font-weight="bold" letter-spacing="2">KATISHA · Your trusted travel partner</text>
</svg>`;

  const buffer = await sharp(Buffer.from(svg))
    .png({ quality: 100 })
    .toBuffer();

  const hash = crypto
    .createHash('sha256')
    .update(buffer)
    .update(data.referenceCode)
    .digest('hex');

  return { buffer, hash };
}
