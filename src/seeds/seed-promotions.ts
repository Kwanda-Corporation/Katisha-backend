import mongoose from 'mongoose';
import { env } from '../config/env';
import { Route } from '../models';

/**
 * Adds demo promotions to existing routes so the promotion UI can be previewed
 * locally — the gold "on promotion" state in the booking agency modal, the
 * system-dashboard highlight, and the Promotions admin page — without wiping
 * the database (unlike `npm run seed`).
 *
 * Safe to re-run: prices are always recalculated from the stored original fare.
 *
 * Usage: npm run seed:promotions
 */
const PROMOTIONS: { destination: string; label: string; discount: number; days: number }[] = [
  { destination: 'Kampala', label: 'Weekend deal', discount: 0.2, days: 7 },
  { destination: 'Nairobi', label: 'Early bird', discount: 0.15, days: 10 },
  { destination: 'Dar es Salaam', label: 'Midweek saver', discount: 0.25, days: 5 },
  { destination: 'Mbarara', label: 'Short-hop special', discount: 0.1, days: 14 },
];

const DAY_MS = 24 * 60 * 60 * 1000;

async function seedPromotions() {
  console.log('[Promotions] Connecting to MongoDB...');
  await mongoose.connect(env.mongodbUri);
  console.log('[Promotions] Connected');

  let total = 0;

  for (const promo of PROMOTIONS) {
    const routes = await Route.find({ origin: 'Kigali', destination: promo.destination, status: 'active' });
    if (routes.length === 0) {
      console.log(`  ! No active route Kigali → ${promo.destination}, skipping`);
      continue;
    }

    const endsAt = new Date(Date.now() + promo.days * DAY_MS);

    for (const route of routes) {
      const originalPrice = typeof route.originalPrice === 'number' ? route.originalPrice : route.price;
      const price = Math.max(1, Math.round(originalPrice * (1 - promo.discount)));

      route.originalPrice = originalPrice;
      route.price = price;
      route.promotionActive = true;
      route.promotionEndsAt = endsAt;
      route.promotionLabel = promo.label;
      await route.save();

      total += 1;
      console.log(`  + ${route.origin} → ${route.destination}: ${originalPrice} → ${price} RWF (${promo.label}, -${Math.round(promo.discount * 100)}%)`);
    }
  }

  console.log('\n═══════════════════════════════════════');
  console.log(`  PROMOTIONS SEEDED: ${total} route(s)`);
  console.log('  View them on /dashboard/promotions or in the booking agency modal.');
  console.log('═══════════════════════════════════════\n');

  await mongoose.disconnect();
  process.exit(0);
}

seedPromotions().catch((err) => {
  console.error('[Promotions] Error:', err);
  process.exit(1);
});
