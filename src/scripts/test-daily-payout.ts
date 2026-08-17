import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import Booking from '../models/Booking';
import PayoutBatch from '../models/PayoutBatch';
import SystemSetting from '../models/SystemSetting';
import { runDailyPayout, reconcilePendingBatches } from '../services/PayoutService';

async function main() {
  await connectDatabase();

  const phone = '250783456789';
  await SystemSetting.findOneAndUpdate(
    { key: 'system_payout_phone' },
    { value: phone },
    { upsert: true, new: true }
  );
  await SystemSetting.findOneAndUpdate(
    { key: 'system_payout_method' },
    { value: 'mom' },
    { upsert: true, new: true }
  );

  const booking = await Booking.create({
    agency: new mongoose.Types.ObjectId(),
    route: new mongoose.Types.ObjectId(),
    user: new mongoose.Types.ObjectId(),
    journeyType: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    travelDate: new Date(),
    travelTime: '08:00',
    seats: 2,
    seatNumbers: ['A1', 'A2'],
    passengerDetails: [{ name: 'Test', phone }],
    totalAmount: 3000,
    systemFee: 600,
    agencyAmount: 3000,
    depositFee: 56,
    payoutFee: 0,
    netSystemFee: 544,
    payoutAmount: 3000,
    payoutTo: phone,
    payoutStatus: 'pending_disbursement',
    paymentStatus: 'paid',
    status: 'confirmed',
    referenceCode: `TEST-${Date.now()}`,
    paymentMethod: 'mom',
    isGuest: false,
    freeTicketUsed: false,
  });

  console.log('Created test booking:', booking.referenceCode, 'payoutStatus:', booking.payoutStatus);

  const result = await runDailyPayout();
  console.log('runDailyPayout result:', JSON.stringify(result, null, 2));

  const after = await Booking.findById(booking._id).lean();
  console.log('Booking after:', after?.payoutStatus, after?.payoutBatchId, after?.disbursedAt);

  const batch = await PayoutBatch.findOne({ batchId: result.batchId }).lean();
  console.log('Batch record:', batch ? {
    batchId: batch.batchId,
    status: batch.status,
    totalAmount: batch.totalAmount,
    bookingCount: batch.bookingCount,
    phoneNumber: batch.phoneNumber,
    payoutId: batch.payoutId,
    balanceBefore: batch.balanceBefore,
    balanceAfter: batch.balanceAfter,
  } : null);

  await Booking.deleteOne({ _id: booking._id });

  console.log('\nWaiting 5s for payout to settle, then reconciling...');
  await new Promise((r) => setTimeout(r, 5000));
  await reconcilePendingBatches();

  const settled = await PayoutBatch.findOne({ batchId: result.batchId }).lean();
  if (settled) {
    const fee =
      settled.status === 'completed' && settled.balanceBefore != null && settled.balanceAfter != null
        ? Math.max(0, settled.balanceBefore - settled.balanceAfter - settled.totalAmount)
        : 0;
    console.log('Settled batch:', {
      status: settled.status,
      balanceBefore: settled.balanceBefore,
      balanceAfter: settled.balanceAfter,
      totalAmount: settled.totalAmount,
      measuredFee: fee,
    });
    await PayoutBatch.deleteOne({ _id: settled._id });
  }

  console.log('Cleanup done.');
  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (e) => {
  console.error('Fatal:', e);
  await mongoose.disconnect();
  process.exit(1);
});
