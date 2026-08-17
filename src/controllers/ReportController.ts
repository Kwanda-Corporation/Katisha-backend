import { Response } from 'express';
import ExcelJS from 'exceljs';
import Booking from '../models/Booking';
import Agency from '../models/Agency';
import { AuthRequest } from '../middlewares/auth';

/* ─── Brand Design System ─────────────────────────────────────────── */

const B = {
  navy:      '1A2E4A',
  gold:      'C9962B',
  midBlue:   '2D4E6E',
  white:     'FFFFFF',
  offWhite:  'F5F7FA',
  rowBand:   'EBF0F6',
  border:    'B8C4D4',
  textDark:  '1A1A2E',
  textMuted: '5A6A7A',
  confirmed: '1E7E34',
  pending:   'C07A00',
  cancelled: 'B91C1C',
  kpiBg:     'E8F1FB',
  coverSub:  'D9E6F2',
};

const ARGB = (hex: string) => `FF${hex}`;

/* ─── Helpers ─────────────────────────────────────────────────────── */

function solidFill(hex: string) {
  return { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: ARGB(hex) } };
}

function allBorders(style: 'thin' | 'medium' | 'hair' = 'thin', color = B.border) {
  const c = { argb: ARGB(color) };
  const s = { style, color: c };
  return { top: s, bottom: s, left: s, right: s };
}

function goldLeftBorders() {
  const gold = { style: 'medium' as const, color: { argb: ARGB(B.gold) } };
  const thin = { style: 'thin' as const, color: { argb: ARGB(B.border) } };
  return { left: gold, top: thin, bottom: thin, right: thin };
}

function colLetter(n: number): string {
  let s = '';
  while (n > 0) { n--; s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); }
  return s;
}

function writeCell(
  ws: ExcelJS.Worksheet, r: number, c: number, v: string | number | undefined | null,
  opts?: {
    font?: Partial<ExcelJS.Font>;
    fill?: any;
    horizontal?: 'left' | 'center' | 'right';
    vertical?: 'top' | 'middle' | 'bottom';
    border?: any;
    numFmt?: string;
    wrap?: boolean;
    indent?: number;
  }
) {
  const cell = ws.getCell(r, c);
  cell.value = v ?? '';
  if (opts?.font) cell.font = { name: 'Calibri', ...opts.font };
  if (opts?.fill) cell.fill = opts.fill;
  if (opts?.border) cell.border = opts.border;
  if (opts?.numFmt) cell.numFmt = opts.numFmt;
  cell.alignment = {
    vertical: opts?.vertical ?? 'middle',
    horizontal: opts?.horizontal ?? 'left',
    wrapText: opts?.wrap ?? true,
    indent: opts?.indent,
  };
  return cell;
}

function mergeCells(
  ws: ExcelJS.Worksheet, range: string, v: string | number | undefined | null,
  opts?: {
    font?: Partial<ExcelJS.Font>;
    fill?: any;
    horizontal?: 'left' | 'center' | 'right';
    vertical?: 'top' | 'middle' | 'bottom';
    border?: any;
    height?: number;
    wrap?: boolean;
    indent?: number;
  }
) {
  ws.mergeCells(range);
  const ref = range.split(':')[0];
  const c = ws.getCell(ref);
  c.value = v ?? '';
  if (opts?.font) c.font = { name: 'Calibri', ...opts.font };
  if (opts?.fill) c.fill = opts.fill;
  if (opts?.border) c.border = opts.border;
  c.alignment = {
    vertical: opts?.vertical ?? 'middle',
    horizontal: opts?.horizontal ?? 'left',
    wrapText: opts?.wrap ?? true,
    indent: opts?.indent,
  };
  if (opts?.height) {
    const endRef = range.split(':')[1];
    const endMatch = endRef.match(/(\d+)/);
    const startMatch = ref.match(/(\d+)/);
    if (endMatch && startMatch) {
      const startRow = parseInt(startMatch[1]);
      const endRow = parseInt(endMatch[1]);
      for (let rr = startRow; rr <= endRow; rr++) ws.getRow(rr).height = opts.height;
    }
  }
}

function setGridLines(ws: ExcelJS.Worksheet, show: boolean) {
  (ws as any).views = [{ state: show ? 'normal' : 'normal', showGridLines: show }];
}

function setFreeze(ws: ExcelJS.Worksheet, ySplit: number, showGridLines = false) {
  (ws as any).views = [{ state: 'frozen', ySplit, showGridLines }];
}

function sectionHeader(ws: ExcelJS.Worksheet, row: number, title: string, lastColNum: number) {
  const lastCol = colLetter(lastColNum);
  mergeCells(ws, `B${row}:${lastCol}${row}`, title, {
    font: { bold: true, size: 11, color: { argb: ARGB(B.white) } },
    fill: solidFill(B.midBlue),
    horizontal: 'left',
    indent: 1,
    height: 22,
  });
  for (let c = 2; c <= lastColNum; c++) {
    ws.getCell(row, c).border = allBorders();
  }
}

function rwf(n: number): string {
  return `${(n || 0).toLocaleString()} RWF`;
}

/* ─── Booking row extraction ──────────────────────────────────────── */

function extractBooking(b: any, idx: number, dateStr: string) {
  const route = b.route as any;
  const u = b.user as any;
  const routeStr = route ? `${route.origin} → ${route.destination}` : `${b.origin} → ${b.destination}`;
  return {
    seq: idx + 1,
    ref: b.referenceCode || '—',
    passenger: u?.name || b.passengerDetails?.[0]?.name || 'Guest',
    phone: b.contactPhone || b.passengerDetails?.[0]?.phone || b.guestPhone || u?.phone || '—',
    route: routeStr,
    pickup: b.pickupPoint || '—',
    destination: b.destination || '—',
    seats: b.seatNumbers?.join(', ') || '—',
    time: b.travelTime || '—',
    travelDate: dateStr,
    status: (b.status?.charAt(0).toUpperCase() + b.status?.slice(1)) || '—',
    payment: (b.paymentStatus?.charAt(0).toUpperCase() + b.paymentStatus?.slice(1)) || '—',
    amount: b.totalAmount || 0,
    created: new Date(b.createdAt).toLocaleDateString(),
  };
}

type BookingRow = ReturnType<typeof extractBooking>;

/* ─── Formula helper ─────────────────────────────────────────────── */

function formulaCell(
  ws: ExcelJS.Worksheet, r: number, c: number,
  formula: string, result: string | number,
  opts?: {
    font?: Partial<ExcelJS.Font>;
    fill?: any;
    horizontal?: 'left' | 'center' | 'right';
    border?: any;
    numFmt?: string;
  }
) {
  const cell = ws.getCell(r, c);
  (cell as any).value = { formula, result };
  if (opts?.font) cell.font = { name: 'Calibri', ...opts.font };
  if (opts?.fill) cell.fill = opts.fill;
  if (opts?.border) cell.border = opts.border;
  if (opts?.numFmt) cell.numFmt = opts.numFmt;
  cell.alignment = { vertical: 'middle', horizontal: opts?.horizontal ?? 'left', wrapText: true };
  return cell;
}

/* ─── Sheet 1: Executive Summary ────────────────────────────────── */

function writeExecutiveSummary(
  wb: ExcelJS.Workbook,
  agencyName: string,
  reportPeriod: string,
  datesCount: number,
  generatedOn: string,
  summary: {
    totalBookings: number;
    confirmed: number;
    pending: number;
    cancelled: number;
    totalRevenue: number;
    avgPerBooking: number;
    avgPerDay: number;
    confirmRate: number;
    peakDay: { date: string; count: number; revenue: number } | null;
    lowDay: { date: string; count: number; revenue: number } | null;
    dailyRows: { date: string; count: number; confirmed: number; revenue: number }[];
  },
) {
  const ws = wb.addWorksheet('Executive Summary', {
    properties: { tabColor: { argb: ARGB(B.gold) } },
  });
  setGridLines(ws, false);

  ws.getColumn(1).width = 3;
  ws.getColumn(2).width = 24;
  ws.getColumn(3).width = 22;
  ws.getColumn(4).width = 24;
  ws.getColumn(5).width = 22;
  ws.getColumn(6).width = 3;

  // Header banner
  ws.getRow(1).height = 10;
  mergeCells(ws, 'A1:F1', undefined, { fill: solidFill(B.navy) });

  ws.getRow(2).height = 22;
  ws.getRow(3).height = 22;
  ws.getRow(4).height = 22;
  mergeCells(ws, 'A2:F4', 'EXECUTIVE SUMMARY', {
    font: { bold: true, size: 28, color: { argb: ARGB(B.white) } },
    fill: solidFill(B.navy),
    horizontal: 'left',
    indent: 2,
    height: 22,
  });

  ws.getRow(5).height = 6;
  mergeCells(ws, 'A5:F5', undefined, { fill: solidFill(B.gold), height: 6 });

  // KPI cards
  const kpis: [string, string, string, string][] = [
    ['Total Bookings', summary.totalBookings.toLocaleString(), 'Total Revenue (RWF)', rwf(summary.totalRevenue)],
    ['Confirmed Trips', summary.confirmed.toLocaleString(), 'Avg Revenue / Booking (RWF)', rwf(summary.avgPerBooking)],
    ['Pending Trips', summary.pending.toLocaleString(), 'Avg Revenue / Day (RWF)', rwf(summary.avgPerDay)],
  ];

  let kr = 7;
  for (const [lLabel, lValue, rLabel, rValue] of kpis) {
    mergeCells(ws, `B${kr}:C${kr + 3}`, `${lLabel}\n${lValue}`, {
      font: { bold: true, size: 18, color: { argb: ARGB(B.navy) } },
      fill: solidFill(B.kpiBg),
      border: goldLeftBorders(),
      horizontal: 'center',
      vertical: 'middle',
      wrap: true,
      height: 20,
    });
    mergeCells(ws, `D${kr}:E${kr + 3}`, `${rLabel}\n${rValue}`, {
      font: { bold: true, size: 18, color: { argb: ARGB(B.navy) } },
      fill: solidFill(B.kpiBg),
      border: goldLeftBorders(),
      horizontal: 'center',
      vertical: 'middle',
      wrap: true,
      height: 20,
    });
    kr += 5;
  }

  // Confirmation rate
  kr += 1;
  sectionHeader(ws, kr, 'BOOKING CONFIRMATION RATE', 5);
  kr += 1;

  const rateColor = summary.confirmRate >= 0.70 ? B.confirmed
    : summary.confirmRate >= 0.40 ? B.pending
    : B.cancelled;
  const rateText = `${(summary.confirmRate * 100).toFixed(0)}%  confirmed   (${summary.confirmed} of ${summary.totalBookings} bookings)`;
  mergeCells(ws, `B${kr}:E${kr}`, rateText, {
    font: { bold: true, size: 14, color: { argb: ARGB(rateColor) } },
    fill: solidFill(B.offWhite),
    border: goldLeftBorders(),
    horizontal: 'center',
    height: 24,
  });

  // Daily breakdown table
  kr += 3;
  sectionHeader(ws, kr, 'DAILY BOOKING BREAKDOWN', 5);
  kr += 1;

  const dHeaders = ['Date', 'Bookings', 'Confirmed', 'Revenue (RWF)'];
  const dCols = [2, 3, 4, 5];
  ws.getRow(kr).height = 18;
  for (let i = 0; i < dHeaders.length; i++) {
    writeCell(ws, kr, dCols[i], dHeaders[i], {
      font: { bold: true, size: 10, color: { argb: ARGB(B.white) } },
      fill: solidFill(B.navy),
      border: allBorders(),
      horizontal: 'center',
    });
  }
  kr += 1;

  const dataStartRow = kr;
  summary.dailyRows.forEach((r, i) => {
    const alt = i % 2 === 0;
    ws.getRow(kr).height = 16;
    writeCell(ws, kr, 2, r.date, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center' });
    writeCell(ws, kr, 3, r.count, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '0' });
    writeCell(ws, kr, 4, r.confirmed, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '0' });
    writeCell(ws, kr, 5, r.revenue, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '#,##0' });
    kr += 1;
  });

  const lastDataRow = kr - 1;
  const totalRevenue = summary.dailyRows.reduce((s, r) => s + r.revenue, 0);
  ws.getRow(kr).height = 20;
  mergeCells(ws, `B${kr}:D${kr}`, 'TOTALS', {
    font: { bold: true, size: 10, color: { argb: ARGB(B.white) } },
    fill: solidFill(B.navy),
    border: allBorders(),
    horizontal: 'right',
    height: 20,
  });
  formulaCell(ws, kr, 5, `SUM(E${dataStartRow}:E${lastDataRow})`, totalRevenue, {
    font: { bold: true, size: 10, color: { argb: ARGB(B.white) } },
    fill: solidFill(B.navy),
    border: allBorders(),
    horizontal: 'center',
    numFmt: '#,##0',
  });
  kr += 2;

  // Performance commentary
  sectionHeader(ws, kr, 'PERFORMANCE COMMENTARY', 5);
  kr += 1;

  const p = summary;
  const para1 = `During the ${reportPeriod}, ${agencyName} recorded ${p.totalBookings} bookings across ${datesCount} travel dates, generating ${rwf(p.totalRevenue)} in confirmed revenue. Of these, ${p.confirmed} trips were confirmed (${(p.confirmRate * 100).toFixed(0)}%) and ${p.pending} remained pending, indicating active demand with moderate conversion.`;

  const para2 = `Total paid revenue reached ${rwf(p.totalRevenue)}, averaging ${rwf(p.avgPerBooking)} per booking and ${rwf(p.avgPerDay)} per active day.${
    p.peakDay ? ` The strongest day was ${p.peakDay.date} with ${p.peakDay.count} bookings and ${rwf(p.peakDay.revenue)}.` : ''
  }${p.lowDay ? ` The lowest revenue day was ${p.lowDay.date} with ${rwf(p.lowDay.revenue)}.` : ''}`;

  const pendingPct = p.totalBookings > 0 ? ((p.pending / p.totalBookings) * 100).toFixed(0) : '0';
  const pendingRevenue = p.pending * p.avgPerBooking;
  const para3 = `To improve the ${(p.confirmRate * 100).toFixed(0)}% confirmation rate, we recommend implementing an automated follow-up message to all pending bookings within 2 hours of creation — particularly for the ${p.pending} bookings still in pending status, which represent ${pendingPct}% of total demand and ${rwf(pendingRevenue)} in recoverable revenue.`;

  const commentary = `${para1}\n\n${para2}\n\n${para3}`;
  mergeCells(ws, `B${kr}:E${kr + 9}`, commentary, {
    font: { italic: true, size: 10, color: { argb: ARGB(B.textDark) } },
    fill: solidFill(B.offWhite),
    border: goldLeftBorders(),
    horizontal: 'left',
    vertical: 'top',
    indent: 1,
    wrap: true,
    height: 12,
  });

  kr += 11;

  // Footer
  mergeCells(ws, `A${kr}:F${kr}`, `Generated by Katisha AI Report Agent  ·  ${generatedOn}  ·  CONFIDENTIAL`, {
    font: { italic: true, size: 8, color: { argb: ARGB(B.textMuted) } },
    horizontal: 'center',
    height: 14,
  });
}

/* ─── Sheet 2: All Bookings ──────────────────────────────────────── */

function writeAllBookings(
  wb: ExcelJS.Workbook,
  agencyName: string,
  generatedOn: string,
  bookings: BookingRow[],
) {
  const ws = wb.addWorksheet('All Bookings', {
    properties: { tabColor: { argb: ARGB(B.midBlue) } },
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  setGridLines(ws, false);

  const HEADERS = ['#', 'Booking Ref', 'Passenger', 'Phone', 'Route', 'Pickup', 'Destination', 'Seats', 'Time', 'Travel Date', 'Status', 'Payment', 'Amount (RWF)', 'Created'];
  const WIDTHS = [5, 22, 24, 18, 24, 16, 16, 9, 9, 14, 13, 11, 16, 14];
  WIDTHS.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  // Banner
  ws.getRow(1).height = 22;
  ws.getRow(2).height = 22;
  ws.getRow(3).height = 22;
  mergeCells(ws, 'A1:N3', 'CONSOLIDATED BOOKINGS REGISTER', {
    font: { bold: true, size: 28, color: { argb: ARGB(B.white) } },
    fill: solidFill(B.navy),
    horizontal: 'left',
    indent: 2,
    height: 22,
  });

  ws.getRow(4).height = 6;
  mergeCells(ws, 'A4:N4', undefined, { fill: solidFill(B.gold), height: 6 });

  ws.getRow(5).height = 14;
  mergeCells(ws, 'A5:N5', `Agency: ${agencyName}   ·   Generated: ${generatedOn}`, {
    font: { italic: true, size: 9, color: { argb: ARGB(B.textMuted) } },
    fill: solidFill(B.offWhite),
    horizontal: 'left',
    indent: 1,
    height: 14,
  });

  ws.getRow(6).height = 6;

  // Column headers
  ws.getRow(7).height = 20;
  HEADERS.forEach((h, i) => {
    writeCell(ws, 7, i + 1, h, {
      font: { bold: true, size: 10, color: { argb: ARGB(B.white) } },
      fill: solidFill(B.navy),
      border: allBorders(),
      horizontal: 'center',
    });
  });

  setFreeze(ws, 8, false);

  // Data rows
  let dataRow = 8;
  bookings.forEach((b, i) => {
    const alt = i % 2 === 0;
    ws.getRow(dataRow).height = 15;

    const statusColor = b.status === 'Confirmed' ? B.confirmed
      : b.status === 'Pending' ? B.pending
      : b.status === 'Cancelled' ? B.cancelled
      : B.textDark;

    const rowData: { val: string | number; fmt?: string; bold?: boolean; color?: string }[] = [
      { val: b.seq },
      { val: b.ref },
      { val: b.passenger },
      { val: b.phone },
      { val: b.route },
      { val: b.pickup },
      { val: b.destination },
      { val: b.seats },
      { val: b.time },
      { val: b.travelDate },
      { val: b.status, bold: true, color: statusColor },
      { val: b.payment },
      { val: b.amount, fmt: '#,##0' },
      { val: b.created },
    ];

    rowData.forEach((d, ci) => {
      writeCell(ws, dataRow, ci + 1, d.val, {
        font: { size: 10, bold: d.bold, color: { argb: ARGB(d.color || B.textDark) } },
        fill: solidFill(alt ? B.white : B.rowBand),
        border: allBorders(),
        horizontal: 'center',
        numFmt: d.fmt,
      });
    });
    dataRow += 1;
  });

  // Totals row
  if (bookings.length > 0) {
    const lastData = dataRow - 1;
    const totalAmount = bookings.reduce((s, b) => s + b.amount, 0);
    ws.getRow(dataRow).height = 20;
    mergeCells(ws, `A${dataRow}:L${dataRow}`, 'TOTAL REVENUE', {
      font: { bold: true, size: 10, color: { argb: ARGB(B.white) } },
      fill: solidFill(B.navy),
      border: allBorders(),
      horizontal: 'right',
      height: 20,
    });
    formulaCell(ws, dataRow, 13, `SUM(M8:M${lastData})`, totalAmount, {
      font: { bold: true, size: 10, color: { argb: ARGB(B.white) } },
      fill: solidFill(B.navy),
      border: allBorders(),
      horizontal: 'center',
      numFmt: '#,##0',
    });
    writeCell(ws, dataRow, 14, undefined, { fill: solidFill(B.navy), border: allBorders() });
  }

  ws.autoFilter = { from: 'A7', to: 'N7' };
}

/* ─── Sheet 3: Daily Performance ────────────────────────────────── */

function writeDailyPerformance(
  wb: ExcelJS.Workbook,
  dailyRows: { date: string; count: number; confirmed: number; pending: number; cancelled: number; revenue: number }[],
) {
  const ws = wb.addWorksheet('Daily Performance', {
    properties: { tabColor: { argb: ARGB(B.gold) } },
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  setGridLines(ws, false);

  const HEADERS = ['Travel Date', 'Total Bookings', 'Confirmed', 'Pending', 'Cancelled', 'Revenue (RWF)', 'Confirm Rate', 'Avg Ticket (RWF)'];
  const WIDTHS = [16, 15, 14, 14, 14, 20, 16, 18];
  WIDTHS.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  ws.getRow(1).height = 22;
  ws.getRow(2).height = 22;
  ws.getRow(3).height = 22;
  mergeCells(ws, 'A1:H3', 'DAILY PERFORMANCE DASHBOARD', {
    font: { bold: true, size: 28, color: { argb: ARGB(B.white) } },
    fill: solidFill(B.navy),
    horizontal: 'left',
    indent: 2,
    height: 22,
  });

  ws.getRow(4).height = 6;
  mergeCells(ws, 'A4:H4', undefined, { fill: solidFill(B.gold), height: 6 });

  ws.getRow(5).height = 6;
  ws.getRow(6).height = 6;

  // Column headers (mid_blue)
  ws.getRow(7).height = 22;
  HEADERS.forEach((h, i) => {
    writeCell(ws, 7, i + 1, h, {
      font: { bold: true, size: 10, color: { argb: ARGB(B.white) } },
      fill: solidFill(B.midBlue),
      border: allBorders(),
      horizontal: 'center',
    });
  });

  setFreeze(ws, 8, false);

  let dataRow = 8;
  dailyRows.forEach((d, i) => {
    const alt = i % 2 === 0;
    const confirmRate = d.count > 0 ? d.confirmed / d.count : 0;
    const avgTicket = d.count > 0 ? Math.round(d.revenue / d.count) : 0;
    const rateColor = confirmRate >= 0.70 ? B.confirmed : confirmRate >= 0.40 ? B.pending : B.cancelled;

    ws.getRow(dataRow).height = 16;

    writeCell(ws, dataRow, 1, d.date, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders() });
    writeCell(ws, dataRow, 2, d.count, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '0' });
    writeCell(ws, dataRow, 3, d.confirmed, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '0' });
    writeCell(ws, dataRow, 4, d.pending, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '0' });
    writeCell(ws, dataRow, 5, d.cancelled, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '0' });
    writeCell(ws, dataRow, 6, d.revenue, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '#,##0' });
    writeCell(ws, dataRow, 7, confirmRate, { font: { bold: true, size: 10, color: { argb: ARGB(rateColor) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '0%' });
    writeCell(ws, dataRow, 8, avgTicket, { font: { size: 10, color: { argb: ARGB(B.textDark) } }, fill: solidFill(alt ? B.offWhite : B.rowBand), border: allBorders(), horizontal: 'center', numFmt: '#,##0' });
    dataRow += 1;
  });

  // Totals/averages
  const lastData = dataRow - 1;
  if (dailyRows.length > 0) {
    const sumB = dailyRows.reduce((s, d) => s + d.count, 0);
    const sumC = dailyRows.reduce((s, d) => s + d.confirmed, 0);
    const sumD = dailyRows.reduce((s, d) => s + d.pending, 0);
    const sumE = dailyRows.reduce((s, d) => s + d.cancelled, 0);
    const sumF = dailyRows.reduce((s, d) => s + d.revenue, 0);
    const avgG = dailyRows.length > 0 ? dailyRows.reduce((s, d) => s + (d.count > 0 ? d.confirmed / d.count : 0), 0) / dailyRows.length : 0;
    const avgH = dailyRows.length > 0 ? dailyRows.reduce((s, d) => s + (d.count > 0 ? Math.round(d.revenue / d.count) : 0), 0) / dailyRows.length : 0;

    ws.getRow(dataRow).height = 20;
    writeCell(ws, dataRow, 1, 'TOTALS / AVERAGES', { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders() });
    formulaCell(ws, dataRow, 2, `SUM(B8:B${lastData})`, sumB, { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders(), horizontal: 'center', numFmt: '0' });
    formulaCell(ws, dataRow, 3, `SUM(C8:C${lastData})`, sumC, { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders(), horizontal: 'center', numFmt: '0' });
    formulaCell(ws, dataRow, 4, `SUM(D8:D${lastData})`, sumD, { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders(), horizontal: 'center', numFmt: '0' });
    formulaCell(ws, dataRow, 5, `SUM(E8:E${lastData})`, sumE, { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders(), horizontal: 'center', numFmt: '0' });
    formulaCell(ws, dataRow, 6, `SUM(F8:F${lastData})`, sumF, { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders(), horizontal: 'center', numFmt: '#,##0' });
    formulaCell(ws, dataRow, 7, `AVERAGE(G8:G${lastData})`, avgG, { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders(), horizontal: 'center', numFmt: '0%' });
    formulaCell(ws, dataRow, 8, `AVERAGE(H8:H${lastData})`, avgH, { font: { bold: true, size: 10, color: { argb: ARGB(B.white) } }, fill: solidFill(B.navy), border: allBorders(), horizontal: 'center', numFmt: '#,##0' });
  }
}

/* ─── Sheet 4: Raw Data ─────────────────────────────────────────── */

function writeRawData(
  wb: ExcelJS.Workbook,
  bookings: BookingRow[],
) {
  const ws = wb.addWorksheet('Raw Data', {
    properties: { tabColor: { argb: 'FF888888' } },
    pageSetup: { orientation: 'landscape', paperSize: 9 },
  });
  setGridLines(ws, true);

  const HEADERS = ['#', 'Booking Ref', 'Passenger', 'Phone', 'Route', 'Pickup', 'Destination', 'Seats', 'Time', 'Travel Date', 'Status', 'Payment', 'Amount (RWF)', 'Created'];
  const WIDTHS = [5, 22, 24, 18, 24, 16, 16, 9, 9, 14, 13, 11, 16, 14];
  WIDTHS.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  // Banner
  ws.getRow(1).height = 18;
  mergeCells(ws, 'A1:N1', 'RAW DATA ARCHIVE — Unmodified booking records for audit and compliance purposes', {
    font: { bold: true, size: 11, color: { argb: ARGB(B.white) } },
    fill: solidFill(B.midBlue),
    horizontal: 'left',
    indent: 1,
    height: 18,
  });

  // Column headers
  ws.getRow(2).height = 16;
  HEADERS.forEach((h, i) => {
    writeCell(ws, 2, i + 1, h, {
      font: { bold: true, size: 9, color: { argb: ARGB(B.white) } },
      fill: solidFill(B.textMuted),
      border: allBorders(),
      horizontal: 'center',
    });
  });

  setFreeze(ws, 3, true);

  let dataRow = 3;
  bookings.forEach((b) => {
    ws.getRow(dataRow).height = 14;
    const vals: (string | number)[] = [
      b.seq, b.ref, b.passenger, b.phone, b.route, b.pickup,
      b.destination, b.seats, b.time, b.travelDate, b.status,
      b.payment, b.amount, b.created,
    ];
    vals.forEach((v, ci) => {
      const c = ws.getCell(dataRow, ci + 1);
      c.value = v;
      c.font = { name: 'Calibri', size: 9, color: { argb: ARGB(B.textDark) } };
      c.alignment = {
        vertical: 'middle',
        horizontal: 'center',
        wrapText: true,
      };
      c.border = {
        bottom: { style: 'thin', color: { argb: ARGB(B.border) } },
        right: { style: 'thin', color: { argb: ARGB(B.border) } },
      };
      if (ci === 12) c.numFmt = '#,##0';
    });
    dataRow += 1;
  });
}

/* ─── Main Controller ─────────────────────────────────────────────── */

export async function generateAgencyReport(req: AuthRequest, res: Response) {
  try {
    const agencyIds = req.user?.role === 'agency_admin'
      ? (await Agency.find({ createdBy: req.user.userId }).select('_id name')).map(a => ({ id: a._id, name: (a as any).name }))
      : [{ id: req.user?.agency, name: '' }];

    if (!agencyIds.length) { res.status(404).json({ ok: false, message: 'No agency found' }); return; }

    const agencyId = agencyIds[0].id;
    let agencyName = agencyIds[0].name;
    if (!agencyName) {
      const d = await Agency.findById(agencyId).select('name');
      agencyName = d?.name || 'Unknown Agency';
    }

    const { startDate, endDate, status, search } = req.query as {
      startDate?: string; endDate?: string; status?: string; search?: string;
    };

    let rangeStart: Date;
    let rangeEnd: Date | undefined;
    if (startDate || endDate) {
      rangeStart = startDate ? new Date(startDate) : new Date(0);
      rangeEnd = endDate ? (() => { const d = new Date(endDate); d.setHours(23, 59, 59, 999); return d; })() : undefined;
    } else {
      rangeStart = new Date();
      rangeStart.setDate(rangeStart.getDate() - 30);
      rangeStart.setHours(0, 0, 0, 0);
    }

    const match: any = { agency: agencyId };
    if (rangeStart) match.createdAt = { $gte: rangeStart };
    if (rangeEnd) { if (!match.createdAt) match.createdAt = {}; match.createdAt.$lte = rangeEnd; }
    if (status) match.status = status;

    let bookings = await Booking.find(match)
      .populate('route', 'origin destination')
      .populate('user', 'name phone')
      .sort({ travelDate: 1, travelTime: 1 })
      .lean();

    if (search) {
      const q = search.toLowerCase();
      bookings = bookings.filter((b: any) => {
        const u = b.user as any;
        const name = u?.name || b.passengerDetails?.[0]?.name || '';
        return (
          (b.referenceCode || '').toLowerCase().includes(q) ||
          name.toLowerCase().includes(q) ||
          (b.origin || '').toLowerCase().includes(q) ||
          (b.destination || '').toLowerCase().includes(q)
        );
      });
    }

    const grouped: Record<string, any[]> = {};
    for (const b of bookings) {
      const key = new Date(b.travelDate).toISOString().split('T')[0];
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(b);
    }
    const dates = Object.keys(grouped).sort();
    const now = new Date();

    const reportPeriod = startDate && endDate
      ? `${new Date(startDate).toLocaleDateString()} – ${new Date(endDate).toLocaleDateString()}`
      : 'Last 30 days';

    const generatedOn = `${now.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} at ${now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;

    const routeSet = new Set<string>();
    for (const b of bookings) {
      const r = b.route as any;
      if (r) routeSet.add(`${r.origin} → ${r.destination}`);
      else if (b.origin && b.destination) routeSet.add(`${b.origin} → ${b.destination}`);
    }
    const routes = Array.from(routeSet);

    const allBookings: BookingRow[] = [];
    let grandTotal = 0, grandConfirmed = 0, grandPending = 0, grandCancelled = 0, grandRevenue = 0;
    const dailyRows: { date: string; count: number; confirmed: number; pending: number; cancelled: number; revenue: number }[] = [];
    const dailySimple: { date: string; count: number; revenue: number }[] = [];

    for (const date of dates) {
      const dayBookings = grouped[date];
      let confirmed = 0, pending = 0, cancelled = 0, dayRev = 0;

      dayBookings.forEach((b, i) => {
        allBookings.push(extractBooking(b, i, date));
        if (b.status === 'confirmed') confirmed++;
        else if (b.status === 'pending') pending++;
        else if (b.status === 'cancelled' || b.status === 'rejected') cancelled++;
        if (b.paymentStatus === 'paid') dayRev += b.totalAmount || 0;
      });

      grandTotal += dayBookings.length;
      grandConfirmed += confirmed;
      grandPending += pending;
      grandCancelled += cancelled;
      grandRevenue += dayRev;

      dailyRows.push({ date, count: dayBookings.length, confirmed, pending, cancelled, revenue: dayRev });
      dailySimple.push({ date, count: dayBookings.length, revenue: dayRev });
    }

    const confirmRate = grandTotal > 0 ? grandConfirmed / grandTotal : 0;
    const avgPerBooking = grandTotal > 0 ? Math.round(grandRevenue / grandTotal) : 0;
    const avgPerDay = dates.length > 0 ? Math.round(grandRevenue / dates.length) : 0;
    const peakDay = dailySimple.length > 0 ? dailySimple.reduce((a, b) => b.count > a.count ? b : a, dailySimple[0]) : null;
    const lowDay = dailySimple.length > 0 ? dailySimple.reduce((a, b) => b.revenue < a.revenue ? b : a, dailySimple[0]) : null;

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Katisha AI Report Agent';
    wb.company = 'Katisha Transport Platform';
    wb.keywords = 'Transport, Agency, Report, Horizon, Rwanda';
    wb.created = now;

    if (dates.length === 0) {
      const ws = wb.addWorksheet('No Data', { properties: { tabColor: { argb: 'FF9CA3AF' } } });
      ws.columns = [{ width: 60 }];
      setGridLines(ws, false);
      mergeCells(ws, 'A1:A3', 'Katisha', {
        font: { bold: true, size: 22, color: { argb: ARGB(B.navy) } },
        vertical: 'middle',
        indent: 1,
        height: 36,
      });
      ws.getCell('A5').value = 'No bookings found for the selected period.';
      ws.getCell('A5').font = { name: 'Calibri', size: 11, color: { argb: ARGB(B.textMuted) } };
      ws.getCell('A5').alignment = { horizontal: 'center', vertical: 'middle' };
      ws.getRow(5).height = 40;
    } else {
      writeExecutiveSummary(wb, agencyName, reportPeriod, dates.length, generatedOn, {
        totalBookings: grandTotal,
        confirmed: grandConfirmed,
        pending: grandPending,
        cancelled: grandCancelled,
        totalRevenue: grandRevenue,
        avgPerBooking,
        avgPerDay,
        confirmRate,
        peakDay: peakDay ? { date: peakDay.date, count: peakDay.count, revenue: peakDay.revenue } : null,
        lowDay: lowDay ? { date: lowDay.date, count: lowDay.count, revenue: lowDay.revenue } : null,
        dailyRows,
      });
      writeAllBookings(wb, agencyName, generatedOn, allBookings);
      writeDailyPerformance(wb, dailyRows);
      writeRawData(wb, allBookings);
    }

    const periodSlug = startDate && endDate ? `${startDate}_to_${endDate}` : 'last_30_days';
    const filename = `Katisha_Enterprise_${agencyName.replace(/\s+/g, '_')}_${periodSlug}.xlsx`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error: any) {
    console.error('Report generation error:', error);
    if (!res.headersSent) res.status(500).json({ ok: false, message: error.message });
  }
}
