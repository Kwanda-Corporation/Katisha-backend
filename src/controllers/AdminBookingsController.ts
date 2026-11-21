import { Response } from 'express';
import PDFDocument from 'pdfkit';
import Booking from '../models/Booking';
import { AuthRequest } from '../middlewares/auth';
import { sendSuccess, sendError } from '../utils/response';

const SAFE_FIELDS = [
  'referenceCode', 'createdAt', 'travelDate', 'travelTime', 'origin', 'destination',
  'pickupPoint', 'seats', 'totalAmount', 'paymentStatus', 'status', 'passengerDetails',
  'guestName', 'guestPhone', 'contactPhone', 'agency', 'user', 'paymentMethod',
  'rejectionReason', 'ticketImage', 'ticketProofImage', 'isGuest',
].join(' ');

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function dayBounds(value: unknown, endOfDay: boolean): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Shared list/report filter so the PDF always matches what the admin sees. */
function buildFilter(req: AuthRequest, includeScope: boolean): any {
  const { status, paymentStatus, agency, search, dateField, from, to, scope } = req.query;
  const filter: any = {};

  if (typeof status === 'string' && status) filter.status = status;
  if (typeof paymentStatus === 'string' && paymentStatus) filter.paymentStatus = paymentStatus;
  if (typeof agency === 'string' && agency) filter.agency = agency;

  // "New" = recently accepted bookings that still need attention. Everything
  // else remains in "All" (cancelled, failed, issued, etc.).
  if (includeScope && scope === 'new') {
    filter.status = { $in: ['pending', 'confirmed'] };
    filter.paymentStatus = { $in: ['processing', 'paid', 'pending'] };
  }

  if (typeof search === 'string' && search.trim()) {
    const rx = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [
      { referenceCode: rx },
      { guestName: rx },
      { guestPhone: rx },
      { contactPhone: rx },
      { origin: rx },
      { destination: rx },
      { 'passengerDetails.name': rx },
      { 'passengerDetails.phone': rx },
    ];
  }

  const field = dateField === 'created' ? 'createdAt' : 'travelDate';
  const start = dayBounds(from, false);
  const end = dayBounds(to, true);
  if (start || end) {
    filter[field] = {
      ...(start ? { $gte: start } : {}),
      ...(end ? { $lte: end } : {}),
    };
  }

  return filter;
}

function rowValue(booking: any, key: string): string {
  switch (key) {
    case 'passenger':
      return booking.passengerDetails?.[0]?.name || booking.guestName || booking.user?.name || '—';
    case 'phone':
      return booking.passengerDetails?.[0]?.phone || booking.guestPhone || booking.contactPhone || booking.user?.phone || '—';
    case 'route':
      return `${booking.origin || ''} → ${booking.destination || ''}`;
    case 'agency':
      return typeof booking.agency === 'object' ? (booking.agency?.name || '—') : '—';
    case 'travelDate':
      return booking.travelDate ? new Date(booking.travelDate).toLocaleDateString('en-GB') : '—';
    case 'createdAt':
      return booking.createdAt ? new Date(booking.createdAt).toLocaleString('en-GB') : '—';
    case 'amount':
      return `${Number(booking.totalAmount || 0).toLocaleString('en-GB')} RWF`;
    case 'status':
      return `${booking.status || '—'} / ${booking.paymentStatus || '—'}`;
    default:
      return String(booking[key] ?? '—');
  }
}

export async function getSystemBookings(req: AuthRequest, res: Response) {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
    const filter = buildFilter(req, true);
    const countFilter = buildFilter(req, false);

    const query = Booking.find(filter)
      .select(SAFE_FIELDS)
      .populate('agency', 'name')
      .populate('user', 'name phone')
      .sort({ createdAt: -1 });

    const [bookings, total, allCount, newCount] = await Promise.all([
      query.clone().skip((page - 1) * limit).limit(limit).lean(),
      Booking.countDocuments(filter),
      Booking.countDocuments(countFilter),
      Booking.countDocuments({
        ...countFilter,
        status: { $in: ['pending', 'confirmed'] },
        paymentStatus: { $in: ['processing', 'paid', 'pending'] },
      }),
    ]);

    return sendSuccess(res, {
      bookings,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      counts: { all: allCount, new: newCount },
    });
  } catch (error: any) {
    return sendError(res, error.message, 500);
  }
}

/** Server-generated PDF of every booking matching the active filters (not just the current page). */
export async function downloadSystemBookingsReport(req: AuthRequest, res: Response) {
  try {
    const filter = buildFilter(req, true);
    const bookings = await Booking.find(filter)
      .select(SAFE_FIELDS)
      .populate('agency', 'name')
      .populate('user', 'name phone')
      .sort({ createdAt: -1 })
      .limit(5000)
      .lean();

    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 36,
      info: { Title: 'Katisha Bookings Report', Author: 'Katisha Admin' },
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="katisha-bookings-${new Date().toISOString().slice(0, 10)}.pdf"`,
    );

    const buffers: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => buffers.push(chunk));
    doc.pipe(res);

    const width = doc.page.width - 72;
    // Widths sum to ~747pt: A4 landscape is 842pt with 36pt margins.
    const columns = [
      { key: 'referenceCode', label: 'Reference', width: 80 },
      { key: 'createdAt', label: 'Booked', width: 85 },
      { key: 'travelDate', label: 'Travel', width: 52 },
      { key: 'passenger', label: 'Passenger', width: 90 },
      { key: 'phone', label: 'Phone', width: 75 },
      { key: 'route', label: 'Route', width: 115 },
      { key: 'agency', label: 'Agency', width: 70 },
      { key: 'seats', label: 'Seats', width: 28 },
      { key: 'amount', label: 'Amount', width: 62 },
      { key: 'status', label: 'Status', width: 90 },
    ];

    const header = (title: string) => {
      doc.fontSize(15).font('Helvetica-Bold').fillColor('#0F172A').text(title, 36, 36);
      doc.fontSize(8).font('Helvetica').fillColor('#64748B');
      const desc = [
        `Generated: ${new Date().toLocaleString('en-GB')}`,
        req.query.from ? `From: ${String(req.query.from)}` : null,
        req.query.to ? `To: ${String(req.query.to)}` : null,
        req.query.status ? `Status: ${String(req.query.status)}` : null,
        req.query.paymentStatus ? `Payment: ${String(req.query.paymentStatus)}` : null,
        req.query.scope === 'new' ? 'Scope: New bookings' : 'Scope: All bookings',
        `Rows: ${bookings.length}`,
      ].filter(Boolean).join('   ·   ');
      doc.text(desc, 36, 56, { width });
      let x = 36;
      const headerY = 78;
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#FFFFFF');
      columns.forEach((col) => {
        doc.rect(x, headerY, col.width - 2, 16).fill('#1D4ED8');
        doc.text(col.label, x + 3, headerY + 4, { width: col.width - 6, height: 9 });
        x += col.width;
      });
      doc.y = headerY + 18;
    };

    header('Katisha — Bookings Report');

    doc.font('Helvetica').fontSize(7.5);
    bookings.forEach((booking: any, index: number) => {
      if (doc.y > doc.page.height - 60) {
        doc.addPage();
        header('Katisha — Bookings Report (continued)');
        doc.font('Helvetica').fontSize(7.5);
      }
      const rowY = doc.y;
      let x = 36;
      columns.forEach((col, colIndex) => {
        if (colIndex % 2 === 0) doc.rect(x, rowY, col.width - 2, 14).fill('#F8FAFC');
        doc.fillColor('#0F172A').text(rowValue(booking, col.key), x + 3, rowY + 3, {
          width: col.width - 6,
          height: 9,
          ellipsis: true,
        });
        x += col.width;
      });
      doc.y = rowY + 14;
      if (index % 2 === 0) doc.moveTo(36, doc.y).lineTo(36 + width, doc.y).strokeColor('#E2E8F0').lineWidth(0.4).stroke();
    });

    doc.fontSize(7).fillColor('#64748B').text('Katisha Bookings Report — confidential', 36, doc.page.height - 28, {
      width,
      align: 'center',
    });
    doc.end();
    await new Promise<void>((resolve, reject) => {
      doc.on('end', () => resolve());
      doc.on('error', reject);
    });
    // Keep the buffer referenced so Node does not garbage-collect chunks while
    // the stream is still being flushed to the response.
    void Buffer.concat(buffers);
  } catch (error: any) {
    if (!res.headersSent) return sendError(res, error.message, 500);
    res.end();
  }
}
