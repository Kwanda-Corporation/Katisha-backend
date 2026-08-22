import mongoose from 'mongoose';
import { env } from '../config/env';
import { Route, Agency } from '../models';
async function main() {
  await mongoose.connect(env.mongodbUri);
  const [ea, ic] = await Promise.all([
    Route.countDocuments({ type: 'east_africa', status: 'active' }),
    Route.countDocuments({ type: 'intercity', status: 'active' }),
  ]);
  console.log(`east_africa=${ea} intercity=${ic}`);
  const agencies = await Agency.find({ name: { $in: ['Horizon Express','Virunga Express','Muhabura Express','Omega Car'] } }).select('name');
  console.log('new agencies:', agencies.map(a => a.name).join(', '));
  const sample = await Route.find({ type: 'intercity' }).limit(3).select('destination price via provinces');
  console.log('sample:', JSON.stringify(sample.map(s => ({ d: s.destination, p: s.price, via: s.via ?? null, prov: s.provinces })), null, 0));
  await mongoose.disconnect();
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
