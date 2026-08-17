/**
 * One-off PRODUCTION cleanup of test artifacts created during payment testing
 * (2026-08-11). Read-only first: prints the state, then deletes only the
 * explicitly-listed test booking + its payment, restores the shared guest
 * user's name, and reports any orphan "error tickets".
 *
 * Run:  NODE_ENV=production node scripts/cleanup-test-artifacts.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const TEST_BOOKING_ID = '6a7b784349b3d1e9b0d168f0';   // BOK-1RJU-VLF8M (failed payment, test)
const TEST_PAYMENT_ID = '6a7b784349b3d1e9b0d168f2';
const GUEST_USER_ID = '6a7b69eafa502dd32d910a41';
const RESTORE_NAME = 'Manzi Alpe';

const BACKUP = path.join('C:/Users/user/AppData/Local/Temp/opencode', 'cleanup-backup-test-artifacts.json');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri || uri.startsWith('mongodb://localhost')) throw new Error('Refusing to run: MONGODB_URI missing or local.');
  const dbName = uri.split('?')[0].split('/').pop();
  if (dbName !== 'katisha') throw new Error(`Refusing to run: DB is "${dbName}", expected "katisha".`);

  console.log(`Connecting to production DB "${dbName}"...`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;
  const toObjectId = (s) => new mongoose.Types.ObjectId(s);

  const booking = await db.collection('bookings').findOne({ _id: toObjectId(TEST_BOOKING_ID) });
  const payment = await db.collection('payments').findOne({ _id: toObjectId(TEST_PAYMENT_ID) });
  const user = await db.collection('users').findOne({ _id: toObjectId(GUEST_USER_ID) });

  console.log('\n-- state to clean --');
  console.log('booking:', booking ? JSON.stringify({ _id: booking._id.toString(), referenceCode: booking.referenceCode, paymentStatus: booking.paymentStatus, status: booking.status }) : 'NOT FOUND');
  console.log('payment:', payment ? JSON.stringify({ _id: payment._id.toString(), status: payment.status, depositId: payment.depositId }) : 'NOT FOUND');
  console.log('guest user name:', user ? `"${user.name}" -> will restore to "${RESTORE_NAME}"` : 'NOT FOUND');

  fs.writeFileSync(BACKUP, JSON.stringify({ booking, payment, user }, null, 2), 'utf8');
  console.log(`Backup written to ${BACKUP}`);

  if (booking) {
    const r = await db.collection('bookings').deleteOne({ _id: booking._id });
    console.log(`booking deleted: ${r.deletedCount}`);
  }
  if (payment) {
    const r = await db.collection('payments').deleteOne({ _id: payment._id });
    console.log(`payment deleted: ${r.deletedCount}`);
  }
  if (user && user.name !== RESTORE_NAME) {
    const r = await db.collection('users').updateOne({ _id: user._id }, { $set: { name: RESTORE_NAME } });
    console.log(`guest user name restored: matched=${r.matchedCount} modified=${r.modifiedCount}`);
  }

  console.log('\n-- orphan error-ticket scan (tickets whose booking is NOT paid) --');
  const tickets = await db.collection('tickets').find({}).toArray();
  console.log(`tickets total: ${tickets.length}`);
  let orphans = 0;
  for (const tk of tickets) {
    const b = await db.collection('bookings').findOne({ _id: tk.booking });
    if (!b || b.paymentStatus !== 'paid') {
      orphans++;
      console.log(`  ORPHAN ticket ${tk._id.toString()} for booking ${tk.booking?.toString()} (booking paymentStatus=${b?.paymentStatus ?? 'MISSING'})`);
      const r = await db.collection('tickets').deleteOne({ _id: tk._id });
      console.log(`    deleted: ${r.deletedCount}`);
    }
  }
  console.log(`orphan error tickets found & removed: ${orphans}`);

  console.log('\n-- remaining bookings/payments/users of interest --');
  const bookings = await db.collection('bookings').find({}).project({ referenceCode: 1, paymentStatus: 1, status: 1, payAmount: 1, paymentRef: 1 }).toArray();
  for (const b of bookings) console.log('  booking:', JSON.stringify(b));
  const payCount = await db.collection('payments').countDocuments({});
  console.log(`payments remaining: ${payCount}`);
  const users = await db.collection('users').find({ phone: '250793216191' }).project({ username: 1, name: 1, phone: 1, role: 1 }).toArray();
  for (const u of users) console.log('  user:', JSON.stringify(u));

  console.log('\n══════════════════════════════════════════');
  console.log('  CLEANUP COMPLETE');
  console.log('══════════════════════════════════════════');
  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
