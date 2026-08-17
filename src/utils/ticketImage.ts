import sharp from 'sharp';
import QRCode from 'qrcode';
import crypto from 'crypto';

interface TicketImageData {
  referenceCode: string;
  origin: string;
  destination: string;
  pickupPoint?: string;
  travelDate: string;
  travelTime: string;
  seats: number;
  seatNumbers?: string[];
  totalAmount: number;
  passengerName?: string;
  passengerPhone?: string;
  agencyName?: string;
  paymentRef?: string;
  estimatedDuration?: string;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const CITY_CODES: Record<string, string> = {
  kigali: 'KGL', musanze: 'MUS', kampala: 'KLA', nairobi: 'NBO', mombasa: 'MBA',
  arusha: 'ARU', gisenyi: 'GIS', huye: 'HUY', rubavu: 'RUB', nyagatare: 'NYG',
  kayonza: 'KAY', ruhango: 'RUH', ngoma: 'NGM', muhanga: 'MUH', rusizi: 'RUS',
  karongi: 'KAR', rwamagana: 'RWM', nyamata: 'NYA', butare: 'BTR', cyangugu: 'CYG',
  bugesera: 'BGS', gicumbi: 'GCM', gatsibo: 'GTS', nyaruguru: 'NYR', nyamasheke: 'NYK',
  ngororero: 'NGR', rutsiro: 'RTS', nyabihu: 'NYB', muhazi: 'MHZ', gakoma: 'GKM',
};

function cityCode(name: string): string {
  const key = name.trim().toLowerCase();
  if (CITY_CODES[key]) return CITY_CODES[key];
  const code = name.trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3);
  return code || 'WGO';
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

function formatDate(d: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  if (!m) return d;
  const mo = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][parseInt(m[2], 10) - 1] || m[2];
  return `${m[3]} ${mo} ${m[1]}`;
}

export async function generateTicketImage(data: TicketImageData): Promise<{ buffer: Buffer; hash: string }> {
  const W = 1000;
  const H = 1500;
  const CX = W / 2;
  const NOTCH_Y = H / 2;
  const TOP_H = Math.round(H * 0.38);

  const qrDataUrl = await QRCode.toDataURL(data.referenceCode, {
    errorCorrectionLevel: 'H',
    margin: 0,
    width: 300,
  });
  const qrBuffer = Buffer.from(qrDataUrl.split(',')[1], 'base64');
  const qrBase64 = qrBuffer.toString('base64');

  const refCode = escapeXml(data.referenceCode).toUpperCase();

  // Palette — premium boarding pass.
  const BLUE = '#0D5CBD';
  const ACCENT = '#1565FF';
  const INK = '#111111';
  const MUTED = '#70757A';
  const DIVIDER = '#D9D9D9';

  const FONT = "Inter, 'Helvetica Neue', Helvetica, Arial, 'Liberation Sans', 'FreeSans', 'DejaVu Sans', sans-serif";
  const MONO = "'Liberation Mono', 'Courier New', monospace";

  const origin = escapeXml(data.origin.trim().toUpperCase()).slice(0, 18);
  const destination = escapeXml(data.destination.trim().toUpperCase()).slice(0, 18);
  const oCode = cityCode(data.origin);
  const dCode = cityCode(data.destination);
  const agency = escapeXml((data.agencyName || 'Katisha')).slice(0, 24);
  const pickup = escapeXml((data.pickupPoint || 'Bus Station')).slice(0, 26);
  const phone = data.passengerPhone ? escapeXml(data.passengerPhone).slice(0, 16) : '';
  const passenger = escapeXml((data.passengerName || 'Passenger')).slice(0, 24);
  const departure = escapeXml(formatTime(data.travelTime));
  const dateShort = escapeXml(formatDate(data.travelDate));
  const seatValue = `${data.seats} Seat${data.seats > 1 ? 's' : ''}`;
  const amt = (data.totalAmount?.toLocaleString() || '0') + ' RWF';
  const routeValue = `${oCode} → ${dCode}`;

  const ticketPath = `
    M ${24},0
    H ${W - 24}
    A 24,24 0 0 1 ${W},24
    V ${NOTCH_Y - 20}
    A 20,20 0 0 0 ${W},${NOTCH_Y + 20}
    V ${H - 24}
    A 24,24 0 0 1 ${W - 24},${H}
    H ${24}
    A 24,24 0 0 1 0,${H - 24}
    V ${NOTCH_Y + 20}
    A 20,20 0 0 0 0,${NOTCH_Y - 20}
    V 24
    A 24,24 0 0 1 24,0
    Z`;

  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <filter id="shadow" x="-15%" y="-15%" width="130%" height="130%">
      <feDropShadow dx="0" dy="10" stdDeviation="16" flood-color="#000000" flood-opacity="0.14"/>
    </filter>
    <clipPath id="ticketClip">
      <path d="${ticketPath}"/>
    </clipPath>
  </defs>

  <!-- White ticket base + soft shadow -->
  <path d="${ticketPath}" fill="#FFFFFF" filter="url(#shadow)"/>

  <!-- ======================= TOP SECTION (royal blue) ======================= -->
  <g clip-path="url(#ticketClip)">
    <rect x="0" y="0" width="${W}" height="${TOP_H}" fill="${BLUE}"/>

    <!-- Wordmark -->
    <text x="${CX}" y="64" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="26" font-weight="bold" letter-spacing="12">KATISHA</text>

    <!-- Flat bus icon -->
    <rect x="${CX - 76}" y="118" width="152" height="56" rx="14" fill="#FFFFFF"/>
    <rect x="${CX - 60}" y="134" width="28" height="20" rx="5" fill="${BLUE}"/>
    <rect x="${CX - 14}" y="134" width="28" height="20" rx="5" fill="${BLUE}"/>
    <rect x="${CX + 32}" y="134" width="28" height="20" rx="5" fill="${BLUE}"/>
    <circle cx="${CX - 44}" cy="176" r="11" fill="#FFFFFF"/>
    <circle cx="${CX - 44}" cy="176" r="4" fill="${BLUE}"/>
    <circle cx="${CX + 44}" cy="176" r="11" fill="#FFFFFF"/>
    <circle cx="${CX + 44}" cy="176" r="4" fill="${BLUE}"/>

    <!-- Departure city -->
    <text x="210" y="356" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="64" font-weight="bold" letter-spacing="3">${oCode}</text>
    <text x="210" y="402" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="28" font-weight="bold" letter-spacing="5">${origin}</text>
    <text x="210" y="440" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="26" letter-spacing="2">${departure}</text>

    <!-- Destination city -->
    <text x="790" y="356" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="64" font-weight="bold" letter-spacing="3">${dCode}</text>
    <text x="790" y="402" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="28" font-weight="bold" letter-spacing="5">${destination}</text>

    <!-- Dotted curved travel path -->
    <path d="M 210,256 Q ${CX},324 790,256" fill="none" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" stroke-dasharray="0.2 22"/>
    <circle cx="210" cy="256" r="7" fill="#FFFFFF"/>
    <circle cx="790" cy="256" r="7" fill="#FFFFFF"/>
  </g>

  <!-- ======================= INFORMATION SECTION ======================= -->
  <g font-family="${FONT}">
    <!-- Row 1 -->
    <text x="100" y="648" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">ROUTE</text>
    <text x="100" y="692" fill="${INK}" font-size="32" font-weight="bold">${routeValue}</text>
    <text x="560" y="648" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">TRAVEL DATE</text>
    <text x="560" y="692" fill="${INK}" font-size="32" font-weight="bold">${dateShort}</text>

    <!-- Row 2 -->
    <text x="100" y="790" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">AGENCY</text>
    <text x="100" y="834" fill="${INK}" font-size="32" font-weight="bold">${agency}</text>
    <text x="560" y="790" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">DEPARTURE</text>
    <text x="560" y="834" fill="${INK}" font-size="32" font-weight="bold">${departure}</text>

    <!-- Row 3 -->
    <text x="100" y="932" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">PICKUP POINT</text>
    <text x="100" y="976" fill="${INK}" font-size="32" font-weight="bold">${pickup}</text>
    <text x="560" y="932" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">SEATS</text>
    <text x="560" y="976" fill="${INK}" font-size="32" font-weight="bold">${seatValue}</text>
  </g>

  <!-- ======================= SEPARATOR ======================= -->
  <line x1="80" y1="1056" x2="920" y2="1056" stroke="${DIVIDER}" stroke-width="2" stroke-dasharray="2 10" stroke-linecap="round"/>

  <!-- ======================= BOTTOM SECTION ======================= -->
  <g font-family="${FONT}">
    <text x="100" y="1140" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">PASSENGER</text>
    <text x="100" y="1180" fill="${INK}" font-size="32" font-weight="bold">${passenger}</text>

    <text x="100" y="1272" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">TOTAL</text>
    <text x="100" y="1312" fill="${INK}" font-size="32" font-weight="bold">${amt}</text>

    ${phone ? `<text x="100" y="1396" fill="${MUTED}" font-size="18" font-weight="bold" letter-spacing="3">PHONE</text>
    <text x="100" y="1432" fill="${INK}" font-size="24" font-weight="bold">${phone}</text>` : ''}
  </g>

  <!-- QR code -->
  <image x="${CX + 140}" y="1122" width="260" height="260" href="data:image/png;base64,${qrBase64}"/>
  <text x="${CX + 270}" y="1428" text-anchor="middle" fill="${MUTED}" font-family="${MONO}" font-size="22" font-weight="bold" letter-spacing="2">${refCode}</text>

  <!-- Footer -->
  <text x="${CX}" y="1470" text-anchor="middle" fill="${MUTED}" font-family="${FONT}" font-size="18" letter-spacing="1">katisha.today &#183; +250 793 216 191 &#183; Scan to verify &#183; Non-transferable</text>

  <!-- Ticket border -->
  <path d="${ticketPath}" fill="none" stroke="${DIVIDER}" stroke-width="2"/>
</svg>`;

  const ticketBuffer = await sharp(Buffer.from(svg))
    .png({ quality: 100 })
    .toBuffer();

  const hash = crypto
    .createHash('sha256')
    .update(ticketBuffer)
    .update(data.referenceCode)
    .digest('hex');

  return { buffer: ticketBuffer, hash };
}
