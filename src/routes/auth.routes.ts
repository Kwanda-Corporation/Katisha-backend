import { Router } from 'express';
import { register, login, refreshToken, getProfile, updateProfile, changePassword, forgotPassword, verifyCode, resetPassword, createUserWithInvite, resendSetupEmail, verifySetupToken, setupAccount, getRewards, googleAuth, completeProfile, registerDeviceToken, unregisterDeviceToken } from '../controllers/AuthController';
import { authenticate, authorize } from '../middlewares/auth';
import { loginLimiter, registerLimiter, forgotPasswordLimiter, changePasswordLimiter } from '../middlewares/rateLimiter';

const router = Router();

router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);
router.post('/google', googleAuth);
router.post('/complete-profile', authenticate, completeProfile);
router.post('/refresh-token', refreshToken);
router.post('/forgot-password', forgotPasswordLimiter, forgotPassword);
router.post('/verify-code', forgotPasswordLimiter, verifyCode);
router.post('/reset-password', forgotPasswordLimiter, resetPassword);
router.get('/profile', authenticate, getProfile);
router.patch('/profile', authenticate, updateProfile);
router.patch('/change-password', authenticate, changePasswordLimiter, changePassword);
router.post('/create-user', authenticate, authorize('system_admin', 'agency_admin'), createUserWithInvite);
router.post('/resend-setup-email', authenticate, authorize('system_admin', 'agency_admin'), resendSetupEmail);
router.get('/verify-setup', verifySetupToken);
router.post('/setup-account', setupAccount);
router.get('/rewards', authenticate, getRewards);
router.post('/device-token', authenticate, registerDeviceToken);
router.delete('/device-token', authenticate, unregisterDeviceToken);
router.post('/logout', (_req, res) => res.status(204).send());

export default router;
