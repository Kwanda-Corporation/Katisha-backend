import { Router } from 'express';
import {
  createBusLayout,
  deleteBusLayout,
  getBusLayout,
  listBusLayouts,
  listPresets,
  updateBusLayout,
} from '../controllers/BusLayoutController';

/** Bus layout template CRUD. Mounted under `/api/v1/admin/bus-layouts`. */
const router = Router();

router.get('/', listBusLayouts);
router.get('/presets', listPresets);
router.get('/:id', getBusLayout);
router.post('/', createBusLayout);
router.put('/:id', updateBusLayout);
router.delete('/:id', deleteBusLayout);

export default router;
