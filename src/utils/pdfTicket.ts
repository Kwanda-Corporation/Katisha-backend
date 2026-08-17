import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import crypto from 'crypto';

interface PdfTicketData {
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
  paymentMethod?: string;
}

export async function generatePdfTicket(data: PdfTicketData): Promise<{ buffer: Buffer; hash: string }> {
  const qrDataUrl = await QRCode.toDataURL(data.referenceCode, {
    errorCorrectionLevel: 'H',
    margin: 1,
    width: 200,
  });

  const doc = new PDFDocument({
    size: [400, 600],
    margin: 0,
    info: {
      Title: `Katisha Ticket - ${data.referenceCode}`,
      Author: 'Katisha Bus Booking',
    },
  });

  // Collect PDF chunks — listener must be registered BEFORE any writes
  const bufs: Buffer[] = [];
  doc.on('data', (d: Buffer) => bufs.push(d));

  const blue = '#1D4ED8';
  const lightBlue = '#DBEAFE';
  const dark = '#0F172A';
  const gray = '#64748B';
  const lightGray = '#E2E8F0';

  doc.rect(0, 0, 400, 600).fill('#FFFFFF');

  // Header
  doc.roundedRect(0, 0, 400, 70, 0).fill(blue);
  doc.fontSize(22).font('Helvetica-Bold').fillColor('#FFFFFF');
  doc.text('Katisha', 20, 18, { width: 160, align: 'left' });
  doc.fontSize(9).font('Helvetica').fillColor('#B0C4DE');
  doc.text('ELECTRONIC TICKET', 20, 44, { width: 160, align: 'left' });
  doc.fontSize(10).font('Helvetica-Bold').fillColor('#FFFFFF');
  doc.text(data.referenceCode, 220, 24, { width: 160, align: 'right' });
  doc.fontSize(8).font('Helvetica').fillColor('#B0C4DE');
  doc.text('Status: CONFIRMED', 220, 42, { width: 160, align: 'right' });

  // QR code
  const qrBuffer = Buffer.from(qrDataUrl.split(',')[1], 'base64');
  doc.image(qrBuffer, 150, 85, { width: 100, height: 100 });

  doc.fontSize(7).font('Helvetica').fillColor(gray);
  doc.text('Scan to verify ticket', 0, 192, { width: 400, align: 'center' });

  doc.moveTo(20, 208).lineTo(380, 208).lineWidth(1).strokeColor(lightGray).stroke();

  // Route
  let y = 220;
  doc.fontSize(8).font('Helvetica-Bold').fillColor(gray);
  doc.text('JOURNEY', 20, y);
  y += 16;
  doc.fontSize(14).font('Helvetica-Bold').fillColor(dark);
  doc.text(data.origin, 20, y, { width: 160 });
  doc.fontSize(14).font('Helvetica-Bold').fillColor(blue);
  doc.text('→', 175, y, { width: 50, align: 'center' });
  doc.fontSize(14).font('Helvetica-Bold').fillColor(dark);
  doc.text(data.destination, 200, y, { width: 180 });

  if (data.pickupPoint) {
    y += 20;
    doc.fontSize(8).font('Helvetica').fillColor(gray);
    doc.text(`Pickup: ${data.pickupPoint}`, 20, y);
  }

  // Details grid
  y += 32;
  doc.roundedRect(20, y, 360, 80, 6).fill(lightBlue);
  const detailsY = y + 10;

  doc.fontSize(7).font('Helvetica-Bold').fillColor(gray);
  doc.text('TRAVEL DATE', 30, detailsY);
  doc.fontSize(10).font('Helvetica-Bold').fillColor(dark);
  doc.text(data.travelDate, 30, detailsY + 12);

  doc.fontSize(7).font('Helvetica-Bold').fillColor(gray);
  doc.text('DEPARTURE', 145, detailsY);
  doc.fontSize(10).font('Helvetica-Bold').fillColor(dark);
  doc.text(data.travelTime, 145, detailsY + 12);

  doc.fontSize(7).font('Helvetica-Bold').fillColor(gray);
  doc.text('SEATS', 270, detailsY);
  doc.fontSize(10).font('Helvetica-Bold').fillColor(dark);
  doc.text(`${data.seats}`, 270, detailsY + 12);

  if (data.passengerName) {
    doc.fontSize(7).font('Helvetica-Bold').fillColor(gray);
    doc.text('PASSENGER', 30, detailsY + 52);
    doc.fontSize(9).font('Helvetica-Bold').fillColor(dark);
    doc.text(data.passengerName, 30, detailsY + 64);
  }
  if (data.passengerPhone) {
    doc.fontSize(7).font('Helvetica-Bold').fillColor(gray);
    doc.text('PHONE', 145, detailsY + 52);
    doc.fontSize(9).font('Helvetica').fillColor(dark);
    doc.text(data.passengerPhone, 145, detailsY + 64);
  }

  y += 95;
  doc.moveTo(20, y).lineTo(380, y).lineWidth(1).strokeColor(lightGray).stroke();

  y += 15;
  doc.fontSize(8).font('Helvetica-Bold').fillColor(gray);
  doc.text('TOTAL AMOUNT', 20, y);
  doc.fontSize(18).font('Helvetica-Bold').fillColor(blue);
  doc.text(`${data.totalAmount?.toLocaleString()} RWF`, 200, y - 4, { width: 180, align: 'right' });

  // Footer
  doc.roundedRect(0, 540, 400, 60, 0).fill(lightBlue);
  doc.fontSize(7).font('Helvetica').fillColor(gray);
  doc.text('This ticket is non-transferable. Present this PDF at boarding.', 20, 550, { width: 360, align: 'center' });
  doc.text('For support, contact your agency or visit katisha.today', 20, 562, { width: 360, align: 'center' });
  doc.fontSize(6).fillColor('#94A3B8');
  doc.text(`Generated: ${new Date().toISOString()}`, 20, 578, { width: 360, align: 'center' });

  // End the document and collect the buffer
  doc.end();
  await new Promise<void>((resolve, reject) => {
    doc.on('end', () => resolve());
    doc.on('error', reject);
  });

  const pdfBuffer = Buffer.concat(bufs);
  const hash = crypto.createHash('sha256').update(pdfBuffer).digest('hex');

  return { buffer: pdfBuffer, hash };
}
