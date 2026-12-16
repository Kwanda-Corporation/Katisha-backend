import PDFDocument from 'pdfkit';
import type { DestinationRequirementsResult, LookupResult } from '../services/TravelRequirementService';

const BLUE = '#0854AE';
const DARK = '#0F172A';
const GRAY = '#64748B';
const LIGHT_BLUE = '#EAF2FF';
const AMBER_BG = '#FEF3C7';
const RED = '#B45309';

/**
 * Generates a printable PDF with the five travel-requirement items, official
 * link, also-carry checklist and mandatory disclaimer.
 * Helvetica/WinAnsi is used, so non-ASCII/emoji are intentionally avoided here.
 */
export async function generateTravelRequirementsPdf(data: LookupResult): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 50, bottom: 50, left: 50, right: 50 },
    info: {
      Title: `Katisha Travel Requirements - ${data.nationality.name} to ${data.destination.name}`,
      Author: 'Katisha Bus Booking',
      Subject: 'Travel requirements',
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const pageWidth = doc.page.width - 100;
  let y = 50;
  const bottomLimit = () => doc.page.height - 70;

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit()) {
      doc.addPage();
      y = 50;
    }
  };

  const clean = (value: string) =>
    String(value || '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u00B7/g, '|')
      .replace(/[\u2192]/g, '->');

  const paragraph = (
    text: string,
    options: { size?: number; bold?: boolean; color?: string; gap?: number; indent?: number } = {},
  ) => {
    const size = options.size ?? 10;
    const indent = options.indent ?? 0;
    doc.font(options.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(options.color || DARK);
    const height = doc.heightOfString(clean(text), { width: pageWidth - indent, lineGap: 2 });
    ensureSpace(height + 2);
    doc.text(clean(text), 50 + indent, y, { width: pageWidth - indent, lineGap: 2 });
    y += height + (options.gap ?? 6);
  };

  // Header band
  doc.rect(0, 0, doc.page.width, 112).fill(BLUE);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(22).text('Katisha', 50, 30);
  doc.font('Helvetica').fontSize(12).fillColor('#D6E6FF').text('Travel Requirements', 50, 58);
  doc.fontSize(9).fillColor('#B9D4FF').text('katisha.today', 50, 80);
  y = 132;

  // Traveller / destination summary
  doc.roundedRect(50, y, pageWidth, 52, 8).fill(LIGHT_BLUE);
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(12)
    .text(clean(`${data.nationality.name} national`), 64, y + 11, { width: pageWidth - 28 });
  doc.fillColor(GRAY).font('Helvetica').fontSize(9)
    .text(
      clean(
        `Travelling to ${data.destination.name}  |  Nationality group: ${
          data.groupUsedLabel || data.nationality.groupLabels.join(', ')
        }  |  Rules reviewed: ${data.lastReviewedAt}`,
      ),
      64,
      y + 29,
      { width: pageWidth - 28 },
    );
  y += 68;

  // Five required items, in order.
  const items: Array<{ n: number; label: string; value: string; note?: string }> = [
    {
      n: 1,
      label: 'Passport',
      value: data.requirement.passport,
      note: data.passportNote,
    },
    {
      n: 2,
      label: 'Visa needed?',
      value:
        data.requirement.visaNeeded === 'Yes' && data.requirement.payOnArrival
          ? 'Yes - you can pay on arrival'
          : data.requirement.visaNeeded,
    },
    {
      n: 3,
      label: 'How to get it',
      value: data.requirement.howToGet,
    },
    {
      n: 4,
      label: 'Amount (USD unless stated)',
      value: data.requirement.amount,
    },
    {
      n: 5,
      label: 'Yellow fever certificate',
      value: data.requirement.yellowFever,
    },
  ];

  for (const item of items) {
    const valueHeight = doc.font('Helvetica-Bold').fontSize(11).heightOfString(clean(item.value), {
      width: pageWidth - 44,
      lineGap: 2,
    });
    const noteHeight = item.note
      ? doc.font('Helvetica').fontSize(9).heightOfString(clean(item.note), { width: pageWidth - 44, lineGap: 1 }) + 4
      : 0;
    ensureSpace(valueHeight + noteHeight + 34);
    doc.circle(62, y + 8, 10).fill(BLUE);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(9).text(String(item.n), 53, y + 3, { width: 18, align: 'center' });
    doc.fillColor(GRAY).font('Helvetica-Bold').fontSize(8).text(item.label.toUpperCase(), 82, y, { width: pageWidth - 44 });
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(11).text(clean(item.value), 82, y + 13, { width: pageWidth - 44, lineGap: 2 });
    let after = y + 13 + valueHeight;
    if (item.note) {
      doc.fillColor(GRAY).font('Helvetica').fontSize(9).text(clean(item.note), 82, after + 2, { width: pageWidth - 44, lineGap: 1 });
      after += noteHeight;
    }
    y = after + 10;
  }

  if (data.requirement.verify) {
    const flag = 'Some details for this route are marked [VERIFY]: sources conflicted or may change. Confirm on the official immigration website before you travel.';
    const h = doc.font('Helvetica-Bold').fontSize(9).heightOfString(clean(flag), { width: pageWidth - 24, lineGap: 2 });
    ensureSpace(h + 16);
    doc.roundedRect(50, y, pageWidth, h + 14, 6).fill(AMBER_BG);
    doc.fillColor(RED).font('Helvetica-Bold').fontSize(9).text(clean(flag), 62, y + 7, { width: pageWidth - 24, lineGap: 2 });
    y += h + 26;
  }

  if (data.requirement.notes) {
    ensureSpace(30);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(10).text('Country notes', 50, y);
    y += 15;
    paragraph(data.requirement.notes, { size: 9.5, color: '#334155', gap: 10 });
  }

  ensureSpace(40);
  doc.fillColor(DARK).font('Helvetica-Bold').fontSize(10).text('Also carry', 50, y);
  y += 15;
  for (const entry of data.alsoCarry) {
    ensureSpace(16);
    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(9.5).text('-', 52, y, { width: 10 });
    const h = doc.font('Helvetica').fontSize(9.5).heightOfString(clean(entry), { width: pageWidth - 20, lineGap: 1 });
    doc.fillColor(DARK).text(clean(entry), 64, y, { width: pageWidth - 20, lineGap: 1 });
    y += Math.max(14, h + 3);
  }
  y += 6;

  if (data.yellowFeverAdvice) {
    ensureSpace(30);
    paragraph(data.yellowFeverAdvice, { size: 8.5, color: GRAY, gap: 12 });
  }

  ensureSpace(46);
  doc.roundedRect(50, y, pageWidth, 38, 6).fill(LIGHT_BLUE);
  doc.fillColor(GRAY).font('Helvetica-Bold').fontSize(8).text('OFFICIAL WEBSITE', 62, y + 7, { width: pageWidth - 24 });
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(10).text(data.requirement.officialUrl, 62, y + 19, {
    width: pageWidth - 24,
    link: data.requirement.officialUrl,
    underline: true,
  });
  y += 52;

  // Disclaimer (always shown verbatim).
  const disclaimerHeight = doc.font('Helvetica-Bold').fontSize(9.5).heightOfString(clean(data.disclaimer), {
    width: pageWidth - 28,
    lineGap: 2,
  });
  ensureSpace(disclaimerHeight + 24);
  doc.roundedRect(50, y, pageWidth, disclaimerHeight + 18, 6).fillAndStroke('#FFF7ED', '#FDBA74');
  doc.fillColor('#7C2D12').font('Helvetica-Bold').fontSize(9.5).text(clean(data.disclaimer), 64, y + 9, {
    width: pageWidth - 28,
    lineGap: 2,
  });
  y += disclaimerHeight + 30;

  // Footer note
  ensureSpace(24);
  doc.fillColor(GRAY).font('Helvetica').fontSize(8)
    .text(clean(`${data.reviewNote} Generated by Katisha on ${new Date().toISOString().slice(0, 10)}.`), 50, y, {
      width: pageWidth,
      align: 'center',
    });

  doc.end();
  await new Promise<void>((resolve, reject) => {
    doc.on('end', () => resolve());
    doc.on('error', reject);
  });
  return Buffer.concat(chunks);
}

function visaSummary(visaNeeded: string, payOnArrival: boolean): string {
  if (visaNeeded === 'Yes' && payOnArrival) return 'Yes - you can pay on arrival';
  return visaNeeded;
}

/**
 * All-nationalities PDF for a destination: every nationality group's five
 * requirement items, nationality-specific exceptions, also-carry checklist,
 * official link and disclaimer.
 */
export async function generateDestinationRequirementsPdf(
  data: DestinationRequirementsResult,
): Promise<Buffer> {
  const dest = data.destination;
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 50, bottom: 50, left: 50, right: 50 },
    info: {
      Title: `Katisha Travel Requirements - ${dest.name} (all nationalities)`,
      Author: 'Katisha Bus Booking',
      Subject: 'Travel requirements for all nationalities',
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const pageWidth = doc.page.width - 100;
  let y = 50;
  const bottomLimit = () => doc.page.height - 70;

  const clean = (value: string) =>
    String(value || '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u00B7/g, '|')
      .replace(/[\u2192]/g, '->');

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit()) {
      doc.addPage();
      y = 50;
    }
  };

  // Header band
  doc.rect(0, 0, doc.page.width, 112).fill(BLUE);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(22).text('Katisha', 50, 30);
  doc.font('Helvetica').fontSize(12).fillColor('#D6E6FF').text('Travel Requirements', 50, 58);
  doc.fontSize(9).fillColor('#B9D4FF').text('katisha.today', 50, 80);
  y = 132;

  // Destination summary
  doc.roundedRect(50, y, pageWidth, 52, 8).fill(LIGHT_BLUE);
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(14)
    .text(clean(dest.name), 64, y + 10, { width: pageWidth - 28 });
  doc.fillColor(GRAY).font('Helvetica').fontSize(9)
    .text(
      clean(`Travel requirements for all nationalities  |  Rules reviewed: ${data.lastReviewedAt}`),
      64,
      y + 30,
      { width: pageWidth - 28 },
    );
  y += 66;

  type GroupItem = DestinationRequirementsResult['groups'][number];
  const groups = data.groups;
  const labelsWhere = (test: (r: GroupItem['requirement']) => boolean) =>
    groups
      .filter((g) => test(g.requirement))
      .map((g) => g.label)
      .join(', ');
  const byValue = (pick: (r: GroupItem['requirement']) => string) => {
    const map = new Map<string, string[]>();
    for (const g of groups) {
      const value = clean((pick(g.requirement) || '').trim());
      if (!value) continue;
      const arr = map.get(value) || [];
      arr.push(g.label);
      map.set(value, arr);
    }
    return Array.from(map.entries());
  };

  const section = (num: number, title: string) => {
    ensureSpace(36);
    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(11)
      .text(`${num}. ${title}`, 50, y, { width: pageWidth });
    y += 16;
  };
  const row = (value: string, appliesTo?: string) => {
    const text = clean(value);
    const h = doc.font('Helvetica').fontSize(9.5)
      .heightOfString(text, { width: pageWidth - 14, lineGap: 1 });
    ensureSpace(h + 4);
    doc.fillColor(DARK).font('Helvetica').fontSize(9.5)
      .text(text, 50, y, { width: pageWidth - 14, lineGap: 1 });
    y += h + 2;
    if (appliesTo) {
      const t = clean(`Applies to: ${appliesTo}`);
      const ah = doc.font('Helvetica-Oblique').fontSize(8)
        .heightOfString(t, { width: pageWidth - 14, lineGap: 1 });
      ensureSpace(ah + 4);
      doc.fillColor(GRAY).font('Helvetica-Oblique').fontSize(8)
        .text(t, 50, y, { width: pageWidth - 14, lineGap: 1 });
      y += ah + 2;
    }
    y += 7;
  };

  // 1. Passport
  section(1, 'Passport');
  const passportRows = byValue((r) => r.passport);
  for (const [value, labels] of passportRows) {
    row(value, passportRows.length > 1 ? labels.join(', ') : undefined);
  }

  // 2. Visa needed?
  section(2, 'Visa needed?');
  const visaBuckets = [
    { title: 'No visa required', labels: labelsWhere((r) => r.visaNeeded === 'No') },
    { title: 'Free visa / free entry', labels: labelsWhere((r) => r.visaNeeded === 'Free') },
    { title: 'Visa required - pay on arrival', labels: labelsWhere((r) => r.visaNeeded === 'Yes' && !!r.payOnArrival) },
    { title: 'Visa required - apply before travel', labels: labelsWhere((r) => r.visaNeeded === 'Yes' && !r.payOnArrival) },
  ].filter((b) => b.labels.length > 0);
  for (const bucket of visaBuckets) {
    row(bucket.title, bucket.labels);
  }

  // 3. How to get it
  section(3, 'How to get it');
  const howRows = byValue((r) => r.howToGet);
  for (const [value, labels] of howRows) {
    row(value, howRows.length > 1 ? labels.join(', ') : undefined);
  }

  // 4. Amount
  section(4, 'Amount (USD unless stated)');
  const amountRows = byValue((r) => r.amount);
  for (const [value, labels] of amountRows) {
    row(value, amountRows.length > 1 ? labels.join(', ') : undefined);
  }

  // 5. Yellow fever certificate
  section(5, 'Yellow fever certificate');
  const yfBuckets = [
    { title: 'Required', labels: labelsWhere((r) => r.yellowFever === 'Required') },
    { title: 'Recommended', labels: labelsWhere((r) => r.yellowFever === 'Recommended') },
  ].filter((b) => b.labels.length > 0);
  for (const bucket of yfBuckets) {
    row(bucket.title, bucket.labels);
  }

  // Notes (unique notes with who they apply to)
  const noteRows = byValue((r) => r.notes || '');
  if (noteRows.length > 0) {
    ensureSpace(28);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(10)
      .text('Notes', 50, y, { width: pageWidth });
    y += 15;
    for (const [value, labels] of noteRows) {
      row(value, noteRows.length > 1 ? labels.join(', ') : undefined);
    }
  }

  if (groups.some((g) => g.requirement.verify)) {
    const flag =
      '[VERIFY] Some details may change or had conflicting sources - confirm on the official website before travel.';
    const fh = doc.font('Helvetica-Oblique').fontSize(8)
      .heightOfString(flag, { width: pageWidth, lineGap: 1 });
    ensureSpace(fh + 6);
    doc.fillColor(RED).font('Helvetica-Oblique').fontSize(8)
      .text(flag, 50, y, { width: pageWidth, lineGap: 1 });
    y += fh + 8;
  }

  // Nationality-specific exceptions
  if (data.exceptions.length > 0) {
    ensureSpace(28);
    doc.fillColor(DARK).font('Helvetica-Bold').fontSize(10)
      .text('Specific nationality exceptions', 50, y, { width: pageWidth });
    y += 16;
    for (const ex of data.exceptions) {
      const r = ex.requirement;
      const summary =
        `Visa: ${visaSummary(r.visaNeeded, r.payOnArrival)} | How to get it: ${r.howToGet} | ` +
        `Amount: ${r.amount} | Yellow fever: ${r.yellowFever}` +
        (r.notes ? ` | Notes: ${r.notes}` : '');
      const text = clean(`${ex.nationalityNames}: ${summary}`);
      const h = doc.font('Helvetica').fontSize(8.5)
        .heightOfString(text, { width: pageWidth, lineGap: 2 });
      ensureSpace(h + 8);
      doc.fillColor(DARK).font('Helvetica').fontSize(8.5)
        .text(text, 50, y, { width: pageWidth, lineGap: 2 });
      y += h + 8;
    }
  }

  // Also carry
  ensureSpace(28);
  doc.fillColor(DARK).font('Helvetica-Bold').fontSize(10)
    .text('Also carry', 50, y, { width: pageWidth });
  y += 15;
  for (const entry of data.alsoCarry) {
    ensureSpace(16);
    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(9.5).text('-', 52, y, { width: 10 });
    const h = doc.font('Helvetica').fontSize(9.5)
      .heightOfString(clean(entry), { width: pageWidth - 20, lineGap: 1 });
    doc.fillColor(DARK).font('Helvetica').fontSize(9.5)
      .text(clean(entry), 64, y, { width: pageWidth - 20, lineGap: 1 });
    y += Math.max(14, h + 3);
  }
  y += 6;

  if (data.yellowFeverAdvice) {
    const advice = clean(data.yellowFeverAdvice);
    const h = doc.font('Helvetica').fontSize(8.5).heightOfString(advice, { width: pageWidth, lineGap: 2 });
    ensureSpace(h + 12);
    doc.fillColor(GRAY).font('Helvetica').fontSize(8.5)
      .text(advice, 50, y, { width: pageWidth, lineGap: 2 });
    y += h + 12;
  }

  // Official website
  ensureSpace(46);
  doc.roundedRect(50, y, pageWidth, 38, 6).fill(LIGHT_BLUE);
  doc.fillColor(GRAY).font('Helvetica-Bold').fontSize(8)
    .text('OFFICIAL WEBSITE', 62, y + 7, { width: pageWidth - 24 });
  doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(10)
    .text(dest.officialUrl, 62, y + 19, {
      width: pageWidth - 24,
      link: dest.officialUrl,
      underline: true,
    });
  y += 52;

  // Disclaimer (verbatim)
  const disclaimer = clean(data.disclaimer);
  const dh = doc.font('Helvetica-Bold').fontSize(9.5)
    .heightOfString(disclaimer, { width: pageWidth - 28, lineGap: 2 });
  ensureSpace(dh + 24);
  doc.roundedRect(50, y, pageWidth, dh + 18, 6).fillAndStroke('#FFF7ED', '#FDBA74');
  doc.fillColor('#7C2D12').font('Helvetica-Bold').fontSize(9.5)
    .text(disclaimer, 64, y + 9, { width: pageWidth - 28, lineGap: 2 });
  y += dh + 30;

  // Footer note
  ensureSpace(24);
  doc.fillColor(GRAY).font('Helvetica').fontSize(8)
    .text(
      clean(`${data.reviewNote} Generated by Katisha on ${new Date().toISOString().slice(0, 10)}.`),
      50,
      y,
      { width: pageWidth, align: 'center' },
    );

  doc.end();
  await new Promise<void>((resolve, reject) => {
    doc.on('end', () => resolve());
    doc.on('error', reject);
  });
  return Buffer.concat(chunks);
}
