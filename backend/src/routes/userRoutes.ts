import { Router } from 'express';
import { searchUsers, searchUsersStats, getUserDetails, updateUser, deleteUserAccount } from '@/controllers/userController';
import { exportPayroll } from '@/controllers/payrollExportController';

const router = Router();

router.get('/', searchUsers);
// /search/stats must be registered before /:id to avoid the param route capturing "search".
router.get('/search/stats', searchUsersStats);
// /payroll-export must precede /:id so the param route does not capture it.
router.get('/payroll-export', exportPayroll);
router.get('/:id', getUserDetails);
router.put('/:id', updateUser);
router.delete('/:id/account', deleteUserAccount);

export default router;
