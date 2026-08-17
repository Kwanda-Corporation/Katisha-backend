/**
 * READ-ONLY: list bookings visible in the owner's "My Trips" and any guest
 * bookings for the test phone, so we can clean up invalid ones.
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

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;
  const users = db.collection('users');
  const bookings = db.collection('bookings');

  const u = await users.findOne({
    $or: [{ username: 'guest_250793216191' }, { _id: new ObjectId('6a7b69eafa502dd32d910a41') }],
  });
  console.log('USER:', u
    ? JSON.stringify({ _id: u._id.toString(), name: u.name, email: u.email, phone: u.phone, role: u.role })
    : 'NOT FOUND');

  const conds = [];
  if (u) conds.push({ user: u._id });
  conds.push({ guestPhone: '250793216191' });
  if (u && u.email) conds.push({ guestEmail: u.email });

  const list = await bookings.find({ $or: conds }).sort({ createdAt: -1 }).toArray();
  console.log('\nBOOKINGS: ' + list.length);
  for (const b of list) {
    console.log(
      `  ${b.referenceCode}  status=${b.status}  paymentStatus=${b.paymentStatus}  ` +
      `ticket=${b.ticketImage ? 'YES' : 'no'}  travel=${new Date(b.travelDate).toISOString().slice(0, 10)}  ` +
      `created=${new Date(b.createdAt).toISOString()}  user=${b.user ? b.user.toString() : 'none'}  ` +
      `payout=${b.payoutStatus}`
    );
  }

  const tickets = db.collection('tickets');
  console.log('\nTOTAL tickets in DB: ' + await tickets.countDocuments({}));

  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
