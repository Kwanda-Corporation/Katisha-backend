/**
 * One-off production cleanup: removes the 3 invalid test bookings (no ticket,
 * never paid) from the owner's "My Trips", along with their payment docs and
 * notifications. Backs everything up to a timestamped JSON first.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri || uri.startsWith('mongodb://localhost')) {
    throw new Error('Refusing to run: MONGODB_URI is missing or looks local.');
  }
  const dbName = uri.split('?')[0].split('/').pop();
  if (dbName !== 'katisha') {
    throw new Error(`Refusing to run: DB is "${dbName}", expected "katisha".`);
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;
  const bookingsCol = db.collection('bookings');
  const paymentsCol = db.collection('payments');
  const notificationsCol = db.collection('notifications');

  const refs = ['BOK-ZRY5-YVOQP', 'BOK-BMOW-K1X50', 'BOK-V1J3-B5EFR'];
  const bookings = await bookingsCol.find({ referenceCode: { $in: refs } }).toArray();
  if (bookings.length !== refs.length) {
    throw new Error(`Expected ${refs.length} bookings, found ${bookings.length}. Aborting.`);
  }

  const ids = bookings.map(b => b._id);
  const payments = await paymentsCol.find({ booking: { $in: ids } }).toArray();
  const notifications = await notificationsCol.find({ booking: { $in: ids } }).toArray();

  const backup = {
    timestamp: new Date().toISOString(),
    bookings,
    payments,
    notifications,
  };
  const backupDir = 'C:\\Users\\user\\AppData\\Local\\Temp\\opencode';
  const backupFile = path.join(backupDir, `cleanup-invalid-bookings-${Date.now()}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2));
  console.log(`Backup written to ${backupFile}`);

  for (const b of bookings) {
    console.log(
      `Deleting ${b.referenceCode}  status=${b.status}  paymentStatus=${b.paymentStatus}  ` +
      `ticket=${b.ticketImage ? 'YES' : 'no'}  deposit?=has-payment`
    );
  }

  const rPay = await paymentsCol.deleteMany({ booking: { $in: ids } });
  const rNotif = await notificationsCol.deleteMany({ booking: { $in: ids } });
  const rBook = await bookingsCol.deleteMany({ _id: { $in: ids } });
  console.log(`\nDeleted payments=${rPay.deletedCount}, notifications=${rNotif.deletedCount}, bookings=${rBook.deletedCount}`);

  const remaining = await bookingsCol.countDocuments({ referenceCode: { $in: refs } });
  console.log(`Bookings still matching refs: ${remaining}`);

  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
