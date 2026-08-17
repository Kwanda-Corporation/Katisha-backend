/**
 * One-off PRODUCTION reconciliation for booking BOK-V1J3-B5EFR.
 *
 * Background: created under the old (pre-fix) payment flow, the booking was
 * marked paymentStatus='paid' and a ticket was issued even though the pawaPay
 * deposit 603db820-dc45-44bd-88c5-e51f314108c1 FAILED (UNSPECIFIED_FAILURE) —
 * no money was ever collected.
 *
 * Actions (approved by user):
 *   - booking:  paymentStatus='failed', payoutStatus='failed' (keeps it out of
 *               the nightly disbursement batch), ticketImage/ticketHash cleared.
 *   - payment:  status='failed'.
 *   - tickets:  delete the ticket doc for this booking.
 *
 * The full pre-change documents are backed up to the temp file first.
 *
 * Run:  NODE_ENV=production node scripts/reconcile-failed-booking.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const REF = 'BOK-V1J3-B5EFR';
const BACKUP = path.join('C:/Users/user/AppData/Local/Temp/opencode', `reconcile-backup-${REF}.json`);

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

  const booking = await db.collection('bookings').findOne({ referenceCode: REF });
  if (!booking) throw new Error(`Booking ${REF} not found.`);
  if (booking.paymentStatus !== 'paid') {
    throw new Error(`Booking ${REF} paymentStatus is "${booking.paymentStatus}" — expected "paid". Aborting (already reconciled?).`);
  }

  const payment = booking.paymentRef
    ? await db.collection('payments').findOne({ _id: new mongoose.Types.ObjectId(booking.paymentRef) })
    : null;
  const ticket = await db.collection('tickets').findOne({ booking: booking._id });

  fs.writeFileSync(BACKUP, JSON.stringify({ booking, payment, ticket }, null, 2), 'utf8');
  console.log(`Backup written to ${BACKUP}`);

  const now = new Date();
  const bookingRes = await db.collection('bookings').updateOne(
    { _id: booking._id },
    { $set: { paymentStatus: 'failed', payoutStatus: 'failed', ticketImage: null, ticketHash: null, reconciledFailedAt: now } }
  );
  console.log(`booking update: matched=${bookingRes.matchedCount} modified=${bookingRes.modifiedCount}`);

  if (payment) {
    const payRes = await db.collection('payments').updateOne(
      { _id: payment._id },
      { $set: { status: 'failed', reconciledFailedAt: now } }
    );
    console.log(`payment update: matched=${payRes.matchedCount} modified=${payRes.modifiedCount}`);
  } else {
    console.log('No payment doc to update.');
  }

  if (ticket) {
    const delRes = await db.collection('tickets').deleteOne({ _id: ticket._id });
    console.log(`ticket delete: deleted=${delRes.deletedCount}`);
  } else {
    console.log('No ticket doc to delete.');
  }

  const after = await db.collection('bookings').findOne({ _id: booking._id });
  const afterPay = payment ? await db.collection('payments').findOne({ _id: payment._id }) : null;
  console.log('\nAFTER:');
  console.log(JSON.stringify({
    referenceCode: after.referenceCode,
    paymentStatus: after.paymentStatus,
    payoutStatus: after.payoutStatus,
    ticketImage: after.ticketImage,
    ticketHash: after.ticketHash,
    reconciledFailedAt: after.reconciledFailedAt,
    paymentStatus2: afterPay?.status,
  }, null, 2));

  console.log('\n══════════════════════════════════════════');
  console.log('  RECONCILIATION COMPLETE');
  console.log('══════════════════════════════════════════');
  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
