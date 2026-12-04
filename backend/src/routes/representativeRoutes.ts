import { Router } from 'express';
import {
  requireRepresentative, getOverview, getPaymentAccounts, getHistory,
  verifyRepresentativePayment, getStudentBoletin,
} from '@/controllers/representativeController';

const router = Router();

router.use(requireRepresentative);
router.get('/overview', getOverview);
router.get('/payment-accounts', getPaymentAccounts);
router.get('/history', getHistory);
router.post('/verify-payment', verifyRepresentativePayment);
router.get('/students/:personId/boletin-data', getStudentBoletin);

export default router;
