import { Router } from 'express';
import { getDistricts, getEastAfricaCities, getProvinces, getOfflineVersion } from '../controllers/DataController';
import { publicCache } from '../middlewares/cache';

const router = Router();

router.get('/districts', publicCache, getDistricts);
router.get('/east-africa-cities', publicCache, getEastAfricaCities);
router.get('/provinces', publicCache, getProvinces);
router.get('/offline-version', publicCache, getOfflineVersion);

export default router;
