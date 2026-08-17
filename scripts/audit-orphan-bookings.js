/**
 * READ-ONLY audit of production bookings affected by the old payment bug.
 *
 * Old behaviour (pre-fix): any booking with payAmount>0 was immediately marked
 * `paymentStatus:'paid'` and a ticket was generated, even though the pawaPay
 * deposit had only been INITIATED (Payment doc left at status 'processing').
 *
 * This script counts bookings whose booking.paymentStatus is 'paid' but whose
 * underlying Payment doc was never confirmed — i.e. tickets issued without a
 * verified payment. It only READS; it does not modify anything.
 *
 * Run:  NODE_ENV=production node scripts/audit-orphan-bookings.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri || uri.startsWith('mongodb://localhost')) {
    throw new Error('Refusing to run: MONGODB_URI is missing or looks local.');
  }
  const dbName = uri.split('?')[0].split('/').pop();
  if (dbName !== 'katisha') {
    throw new Error(`Refusing to run: DB is "${dbName}", expected "katisha".`);
  }

  console.log(`Connecting to production DB "${dbName}"...`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;
  const bookingsCol = db.collection('bookings');
  const paymentsCol = db.collection('payments');

  const total = await bookingsCol.countDocuments({});
  console.log(`\nTotal bookings: ${total}\n`);

  const byStatus = await bookingsCol.aggregate([
    { $group: { _id: '$paymentStatus', n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]).toArray();
  console.log('Bookings by paymentStatus:');
  for (const s of byStatus) console.log(`  ${String(s._id).padEnd(12)} ${s.n}`);

  const paid = await bookingsCol.aggregate([
    { $match: { paymentStatus: 'paid', payAmount: { $gt: 0 } } },
    { $project: { _id: 1, referenceCode: 1, payAmount: 1, totalAmount: 1, paymentRef: 1, transactionRef: 1, ticketImage: 1, createdAt: 1, travelDate: 1, status: 1 } },
    { $sort: { createdAt: -1 } },
  ]).toArray();
  console.log(`\n` + '='.repeat(70));
  console.log(`PAID-intent bookings (paymentStatus='paid', payAmount>0): ${paid.length}`);
  const totalRwf = paid.reduce((a, b) => a + (Number(b.payAmount) || 0), 0);
  console.log(`Total payAmount RWF involved: ${totalRwf.toLocaleString()}`);

  const paymentIds = [...new Set(paid.map(b => b.paymentRef).filter(Boolean))].map(r => {
    try { return new ObjectId(r); } catch { return null; }
  }).filter(Boolean);
  const paymentDocs = await paymentsCol.find({ _id: { $in: paymentIds } }).toArray();
  const payById = new Map(paymentDocs.map(p => [p._id.toString(), p]));

  const noPayment = [];      // paymentRef missing or no Payment doc
  const notConfirmed = [];   // Payment doc exists but status != 'paid'
  const confirmed = [];      // Payment doc exists with status 'paid'

  for (const b of paid) {
    if (!b.paymentRef) { noPayment.push(b); continue; }
    const p = payById.get(b.paymentRef.toString());
    if (!p) { noPayment.push(b); continue; }
    if (p.status === 'paid') confirmed.push({ b, p });
    else notConfirmed.push({ b, p });
  }

  console.log(`\nOf those, payment-confirmed (Payment.status='paid'): ${confirmed.length}`);
  console.log(`Of those, Payment doc exists but NOT confirmed: ${notConfirmed.length}`);
  console.log(`Of those, NO Payment doc / no paymentRef: ${noPayment.length}`);

  const pStatusDist = {};
  for (const x of notConfirmed) pStatusDist[x.p.status] = (pStatusDist[x.p.status] || 0) + 1;
  console.log('  Payment.status distribution (unconfirmed):', JSON.stringify(pStatusDist));

  const finalRows = [...notConfirmed.map(x => x.b), ...noPayment];
  const orphanTotal = finalRows.length;
  const orphanRwf = finalRows.reduce((a, b) => a + (Number(b.payAmount) || 0), 0);

  const show = (label, rows, from) => {
    console.log(`\n--- ${label} (showing up to ${from} most recent) ---`);
    for (const r of rows.slice(0, from)) {
      const b = r.b || r;
      const p = r.p;
      console.log(
        `  ${b.referenceCode}  created=${(b.createdAt || '').toISOString?.() || b.createdAt}  ` +
        `pay=${b.payAmount} RWF  travel=${(b.travelDate || '').toISOString?.().slice(0, 10) || b.travelDate}  ` +
        `ticket=${b.ticketImage ? 'YES' : 'no'}  booking.status=${b.status}  ` +
        `payment.status=${p ? p.status : 'N/A'}  depositId=${p ? p.depositId : 'N/A'}`
      );
    }
  };
  show('PAID + NOT confirmed (orphans)', notConfirmed, 10);
  show('PAID + no Payment doc (orphans)', noPayment, 10);

  const noTicketOrphans = finalRows.filter(b => !b.ticketImage).length;
  console.log(`\nOrphan total: ${orphanTotal} (${orphanRwf.toLocaleString()} RWF); of these, tickets issued: ${orphanTotal - noTicketOrphans}`);

  console.log('\n══════════════════════════════════════════');
  console.log('  AUDIT COMPLETE (read-only, nothing modified)');
  console.log('══════════════════════════════════════════');
  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
