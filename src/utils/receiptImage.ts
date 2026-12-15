import sharp from 'sharp';
import crypto from 'crypto';

export interface ReceiptImageData {
  referenceCode: string;
  origin: string;
  destination: string;
  travelDate: string;
  travelTime: string;
  seats: number;
  seatNumbers?: string[];
  totalAmount: number;
  passengerName?: string;
  passengerPhone?: string;
  agencyName?: string;
  paymentMethod?: string;
  /** Cash-at-station reservations are not paid yet; label the receipt accordingly. */
  payOnArrival?: boolean;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDate(d: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
  if (!m) return d;
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const month = months[parseInt(m[2], 10) - 1] || m[2];
  return `${m[3]} ${month} ${m[1]}`;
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

/**
 * Generates the booking receipt shown to the passenger until (and after) the
 * agent issues the physical ticket. It is deliberately different from the
 * boarding-pass ticket: it is proof of payment and booking, not a travel pass.
 */
export async function generateReceiptImage(
  data: ReceiptImageData
): Promise<{ buffer: Buffer; hash: string }> {
  const W = 1000;
  const H = 1400;
  const CX = W / 2;
  const PAD = 64;

  const BLUE = '#0D5CBD';
  const BLUE_DARK = '#083B7A';
  const BLUE_LIGHT = '#EAF1FB';
  const INK = '#111827';
  const MUTED = '#6B7280';
  const DIVIDER = '#E5E7EB';
  const GREEN = '#047857';
  const GREEN_BG = '#ECFDF5';

  const ref = escapeXml(data.referenceCode).toUpperCase();
  const passenger = escapeXml(data.passengerName || 'Passenger').slice(0, 28);
  const origin = escapeXml(data.origin.trim().toUpperCase()).slice(0, 18);
  const destination = escapeXml(data.destination.trim().toUpperCase()).slice(0, 18);
  const date = escapeXml(formatDate(data.travelDate));
  const time = escapeXml(formatTime(data.travelTime));
  const agency = escapeXml(data.agencyName || 'Katisha').slice(0, 28);
  const phone = data.passengerPhone ? escapeXml(data.passengerPhone).slice(0, 18) : '';
  const seatValue = `${data.seats} seat${data.seats > 1 ? 's' : ''}`;
  const amount = `${(data.totalAmount || 0).toLocaleString()} RWF`;
  const payment = escapeXml((data.paymentMethod || 'Mobile Money').toUpperCase());
  const payOnArrival = data.payOnArrival === true;
  const statusLine = payOnArrival ? 'Payment on arrival' : 'Payment confirmed';
  const statusBadge = payOnArrival ? 'PAYMENT ON ARRIVAL' : 'PAYMENT CONFIRMED';
  const amountLabel = payOnArrival ? 'AMOUNT TO PAY' : 'AMOUNT PAID';
  const statusPillWidth = payOnArrival ? 248 : 208;
  const noticeTitle = payOnArrival
    ? 'Pay in cash at the bus station.'
    : 'Keep this receipt safe.';
  const noticeBody = payOnArrival
    ? `Present this receipt at the station and pay ${amount}.`
    : 'Your physical ticket will be issued by the agent at boarding.';

  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <clipPath id="headerClip">
      <rect x="0" y="0" width="${W}" height="330" rx="0"/>
    </clipPath>
  </defs>

  <rect width="${W}" height="${H}" fill="#FFFFFF"/>

  <!-- Header band -->
  <g clip-path="url(#headerClip)">
    <rect width="${W}" height="330" fill="${BLUE}"/>
    <circle cx="${W - 80}" cy="60" r="150" fill="#FFFFFF" opacity="0.05"/>
    <circle cx="${W - 30}" cy="300" r="120" fill="#FFFFFF" opacity="0.06"/>
  </g>

  <text x="${CX}" y="82" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="30" font-weight="bold" letter-spacing="12">KATISHA</text>
  <text x="${CX}" y="118" text-anchor="middle" fill="#C7DBF5" font-family="${FONT}" font-size="18" letter-spacing="2">Your trusted travel partner</text>

  <circle cx="${CX}" cy="196" r="38" fill="#FFFFFF"/>
  <path d="M ${CX - 16} 196 l 11 11 l 22 -24" fill="none" stroke="${GREEN}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>

  <text x="${CX}" y="272" text-anchor="middle" fill="#FFFFFF" font-family="${FONT}" font-size="38" font-weight="bold">BOOKING RECEIPT</text>
  <text x="${CX}" y="306" text-anchor="middle" fill="#D6E4F7" font-family="${FONT}" font-size="20">${statusLine} &#183; Booking reference ${ref}</text>

  <!-- Main card (flat white, no shadow) -->
  <rect x="${PAD}" y="372" width="${W - PAD * 2}" height="800" rx="22" fill="#FFFFFF"/>

  <!-- Status pill -->
  <rect x="${PAD + 40}" y="412" width="${statusPillWidth}" height="44" rx="22" fill="${GREEN_BG}"/>
  <circle cx="${PAD + 66}" cy="434" r="7" fill="${GREEN}"/>
  <text x="${PAD + 84}" y="441" fill="${GREEN}" font-family="${FONT}" font-size="18" font-weight="bold" letter-spacing="1">${statusBadge}</text>

  <text x="${W - PAD - 40}" y="441" text-anchor="end" fill="${MUTED}" font-family="${MONO}" font-size="22" font-weight="bold">${ref}</text>

  <!-- Passenger -->
  <text x="${PAD + 40}" y="522" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">PASSENGER</text>
  <text x="${PAD + 40}" y="560" fill="${INK}" font-family="${FONT}" font-size="30" font-weight="bold">${passenger}</text>
  ${phone ? `<text x="${PAD + 40}" y="590" fill="${MUTED}" font-family="${FONT}" font-size="19">${phone}</text>` : ''}

  <text x="${W - PAD - 40}" y="522" text-anchor="end" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">AGENCY</text>
  <text x="${W - PAD - 40}" y="560" text-anchor="end" fill="${INK}" font-family="${FONT}" font-size="26" font-weight="bold">${agency}</text>

  <line x1="${PAD + 40}" y1="626" x2="${W - PAD - 40}" y2="626" stroke="${DIVIDER}" stroke-width="2"/>

  <!-- Journey -->
  <text x="${PAD + 40}" y="692" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">ROUTE</text>
  <text x="${PAD + 40}" y="736" fill="${INK}" font-family="${FONT}" font-size="30" font-weight="bold">${origin} &#8594; ${destination}</text>

  <text x="${W - PAD - 40}" y="692" text-anchor="end" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">TRAVEL DATE</text>
  <text x="${W - PAD - 40}" y="736" text-anchor="end" fill="${INK}" font-family="${FONT}" font-size="28" font-weight="bold">${date}</text>

  <text x="${PAD + 40}" y="806" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">DEPARTURE</text>
  <text x="${PAD + 40}" y="846" fill="${INK}" font-family="${FONT}" font-size="28" font-weight="bold">${time}</text>

  <text x="${W - PAD - 40}" y="806" text-anchor="end" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">SEATS</text>
  <text x="${W - PAD - 40}" y="846" text-anchor="end" fill="${INK}" font-family="${FONT}" font-size="28" font-weight="bold">${seatValue}</text>

  <line x1="${PAD + 40}" y1="900" x2="${W - PAD - 40}" y2="900" stroke="${DIVIDER}" stroke-width="2"/>

  <!-- Amount -->
  <text x="${PAD + 40}" y="958" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">${amountLabel}</text>
  <text x="${PAD + 40}" y="1002" fill="${BLUE_DARK}" font-family="${FONT}" font-size="38" font-weight="bold">${amount}</text>

  <text x="${W - PAD - 40}" y="958" text-anchor="end" fill="${MUTED}" font-family="${FONT}" font-size="16" font-weight="bold" letter-spacing="3">METHOD</text>
  <text x="${W - PAD - 40}" y="1002" text-anchor="end" fill="${INK}" font-family="${FONT}" font-size="24" font-weight="bold">${payment}</text>

  <!-- Notice -->
  <rect x="${PAD + 40}" y="1050" width="${W - PAD * 2 - 80}" height="88" rx="12" fill="${BLUE_LIGHT}"/>
  <rect x="${PAD + 40}" y="1050" width="6" height="88" rx="3" fill="${BLUE}"/>
  <text x="${PAD + 68}" y="1084" fill="${BLUE_DARK}" font-family="${FONT}" font-size="19" font-weight="bold">${escapeXml(noticeTitle)}</text>
  <text x="${PAD + 68}" y="1114" fill="${BLUE_DARK}" font-family="${FONT}" font-size="18">${escapeXml(noticeBody)}</text>

  <!-- Footer -->
  <text x="${CX}" y="1256" text-anchor="middle" fill="${MUTED}" font-family="${FONT}" font-size="17" font-weight="bold" letter-spacing="2">NEED HELP?</text>
  <text x="${CX}" y="1290" text-anchor="middle" fill="${INK}" font-family="${FONT}" font-size="19">+250 793 216 191  &#183;  support@katisha.today</text>
  <text x="${CX}" y="1328" text-anchor="middle" fill="#9CA3AF" font-family="${FONT}" font-size="16">katisha.today &#183; This receipt is not a travel ticket.</text>
</svg>`;

  const buffer = await sharp(Buffer.from(svg)).png({ quality: 100 }).toBuffer();

  const hash = crypto
    .createHash('sha256')
    .update(buffer)
    .update(data.referenceCode)
    .digest('hex');

  return { buffer, hash };
}
