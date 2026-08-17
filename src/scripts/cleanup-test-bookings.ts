import mongoose from 'mongoose';
import { env } from '../config/env';
import Booking from '../models/Booking';
import Payment from '../models/Payment';
import Ticket from '../models/Ticket';
import Notification from '../models/Notification';

/**
 * PRODUCTION cleanup: delete E2E test bookings.
 *
 * Matches:
 *   - reference codes: BOK-RBOD-ZB9HX, BOK-UCGC-1XCUP
 *   - phone: 0793216191 / 250793216191 (contactPhone, guestPhone, passengerDetails.phone, Payment.phone)
 *
 * For each matching booking it deletes the booking plus its payments, tickets
 * and notifications (mirrors what the app does when a booking is removed).
 *
 * Usage:
 *   NODE_ENV=production npx ts-node-dev --transpile-only src/scripts/cleanup-test-bookings.ts --dry-run
 *   NODE_ENV=production npx ts-node-dev --transpile-only src/scripts/cleanup-test-bookings.ts
 */

const REFERENCE_CODES = ['BOK-RBOD-ZB9HX', 'BOK-UCGC-1XCUP'];
const TEST_PHONES = ['0793216191', '250793216191'];

const toMsisdn = (phone: string): string => phone.replace(/[^0-9]/g, '').replace(/^0+/, '');

async function main() {
  const dryRun = process.argv.includes('--dry-run');

  console.log('═══ TEST BOOKING CLEANUP ═══');
  console.log(`  Environment : ${env.nodeEnv}`);
  console.log(`  Mode        : ${dryRun ? 'DRY RUN (no changes)' : 'EXECUTE (deletes data)'}`);
  console.log(`  Reference   : ${REFERENCE_CODES.join(', ')}`);
  console.log(`  Phone       : ${TEST_PHONES.join(', ')}`);

  const or: any[] = [{ referenceCode: { $in: REFERENCE_CODES } }];
  for (const raw of TEST_PHONES) {
    const m = toMsisdn(raw);
    or.push({ contactPhone: { $in: [raw, m] } });
    or.push({ guestPhone: { $in: [raw, m] } });
    or.push({ 'passengerDetails.phone': { $in: [raw, m] } });
  }

  const bookings = await Booking.find({ $or: or });
  console.log(`\n  Found ${bookings.length} matching booking(s):`);
  for (const b of bookings) {
    console.log(`    • ${b.referenceCode}  | status=${b.status} payment=${b.paymentStatus}  | phone=${b.guestPhone || b.contactPhone || b.passengerDetails?.[0]?.phone || '-'}  | created=${b.createdAt?.toISOString?.()}`);
  }

  if (bookings.length === 0) {
    console.log('\n  Nothing to clean up.');
    await mongoose.disconnect();
    return;
  }

  if (dryRun) {
    console.log('\n  DRY RUN — no data changed. Re-run without --dry-run to delete.');
    await mongoose.disconnect();
    return;
  }

  const ids = bookings.map((b) => b._id);
  const payments = await Payment.deleteMany({ booking: { $in: ids } });
  const tickets = await Ticket.deleteMany({ booking: { $in: ids } });
  const notifications = await Notification.deleteMany({ booking: { $in: ids } });
  const bookingResult = await Booking.deleteMany({ _id: { $in: ids } });

  console.log('\n  Deleted:');
  console.log(`    Bookings      : ${bookingResult.deletedCount}`);
  console.log(`    Payments      : ${payments.deletedCount}`);
  console.log(`    Tickets       : ${tickets.deletedCount}`);
  console.log(`    Notifications : ${notifications.deletedCount}`);
  console.log('\n  Cleanup complete.');

  await mongoose.disconnect();
}

mongoose
  .connect(env.mongodbUri)
  .then(main)
  .catch((e) => {
    console.error('Fatal:', e);
    process.exit(1);
  });
