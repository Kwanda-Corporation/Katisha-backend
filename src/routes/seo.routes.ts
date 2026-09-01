import { Router } from 'express';
import { publicCache } from '../middlewares/cache';
import { getSitemap } from '../controllers/SeoController';
import { sitemapRateLimiter } from '../middlewares/rateLimiter';

const router = Router();

router.get('/sitemap-routes.xml', sitemapRateLimiter, publicCache, getSitemap);

export default router;
