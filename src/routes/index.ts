import { Router } from 'express';
import authRoutes from './auth.routes';
import agencyRoutes from './agency.routes';
import routeRoutes from './route.routes';
import bookingRoutes from './booking.routes';
import dashboardRoutes from './dashboard.routes';
import dataRoutes from './data.routes';
import userRoutes from './user.routes';
import settingRoutes from './setting.routes';
import analyticsRoutes from './analytics.routes';
import notificationRoutes from './notification.routes';
import routePricesRoutes from './routePrices.routes';
import departureBlockRoutes from './departureBlock.routes';
import scheduleRoutes from './schedule.routes';
import accountingRoutes from './accounting.routes';
import seoRoutes from './seo.routes';
import promoterRoutes from './promoter.routes';

const router = Router();

router.use('/auth', authRoutes);
router.use('/agencies', agencyRoutes);
router.use('/routes', routeRoutes);
router.use('/route-prices', routePricesRoutes);
router.use('/bookings', bookingRoutes);
router.use('/departure-blocks', departureBlockRoutes);
router.use('/schedules', scheduleRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/data', dataRoutes);
router.use('/users', userRoutes);
router.use('/settings', settingRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/notifications', notificationRoutes);
router.use('/accounting', accountingRoutes);
router.use('/seo', seoRoutes);
router.use('/promoter', promoterRoutes);

export default router;
