import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import Route from '../models/Route';
import Booking from '../models/Booking';
import SystemSetting from '../models/SystemSetting';

async function main() {
  await connectDatabase();

  const feeSetting = await SystemSetting.findOne({ key: 'system_fee_percentage' }).lean();
  console.log('system_fee_percentage =', feeSetting?.value, '(%)');

  const routes = await Route.find({ status: 'active' }).select('type origin destination price').lean();
  console.log(`\nActive routes: ${routes.length}`);

  const ea = routes.filter((r) => r.type === 'east_africa');

  const avg = (arr: number[]) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
  const min = (arr: number[]) => (arr.length ? Math.min(...arr) : 0);
  const max = (arr: number[]) => (arr.length ? Math.max(...arr) : 0);

  console.log('\n─ Route price stats (active) ─');
  console.log(`east_africa: count=${ea.length}  min=${min(ea.map(r => r.price))}  avg=${avg(ea.map(r => r.price))}  max=${max(ea.map(r => r.price))}`);

  console.log('\n─ East Africa routes ─');
  ea.forEach((r) => console.log(`  ${r.origin} → ${r.destination}: ${r.price} RWF`));

  const bookingType = await Booking.aggregate([
    { $group: { _id: '$journeyType', count: { $sum: 1 }, avgSeats: { $avg: '$seats' }, revenue: { $sum: '$totalAmount' } } },
  ]);
  console.log('\n─ Bookings by journey type (all time) ─');
  bookingType.forEach((b) => console.log(`  ${b._id}: count=${b.count}  avgSeats=${b.avgSeats?.toFixed(1)}  totalRevenue=${b.revenue}`));

  const daily = await Booking.aggregate([
    { $match: { createdAt: { $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  console.log('\n─ Bookings per day (last 30 days) ─');
  daily.forEach((d) => console.log(`  ${d._id}: ${d.count}`));

  const last7 = daily.slice(-7);
  console.log('\navg bookings/day (last 7 days):', last7.length ? Math.round(last7.reduce((a, b) => a + b.count, 0) / last7.length) : 0);

  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (e) => {
  console.error('Fatal:', e);
  await mongoose.disconnect();
  process.exit(1);
});
