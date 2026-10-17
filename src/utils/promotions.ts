import Route from '../models/Route';

/**
 * Revert any promotion whose end date has passed, restoring the original fare.
 * Called on read paths (route search, promotions admin) so an expired promotion
 * never leaks a discounted price to customers.
 */
export async function revertExpiredPromotions(): Promise<void> {
  const now = new Date();
  const expired = await Route.find({
    promotionActive: true,
    promotionEndsAt: { $ne: null, $lt: now },
  });
  if (expired.length === 0) return;

  await Promise.all(
    expired.map((route) => {
      route.price = typeof route.originalPrice === 'number' ? route.originalPrice : route.price;
      route.promotionActive = false;
      route.originalPrice = undefined;
      route.promotionEndsAt = undefined;
      route.promotionLabel = undefined;
      return route.save();
    })
  );
}
