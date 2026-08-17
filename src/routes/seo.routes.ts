import { Router } from 'express';
import { publicCache } from '../middlewares/cache';
import { getSitemap } from '../controllers/SeoController';

const router = Router();

router.get('/sitemap-routes.xml', publicCache, getSitemap);

export default router;
