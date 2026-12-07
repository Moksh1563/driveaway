const express = require('express');
const router = express.Router();
const { register, verifyRegistration, resendRegistrationCode, login, logout, getMe, updateProfile, changePassword, forgotPassword, resetPassword } = require('../controllers/authController');
const { googleConfig, googleLogin } = require('../controllers/googleAuthController');
const { protect } = require('../middleware/authMiddleware');

router.get('/google/config', googleConfig);
router.post('/google', googleLogin);
router.post('/register', register);
router.post('/register/verify', verifyRegistration);
router.post('/register/resend', resendRegistrationCode);
router.post('/login', login);
router.post('/logout', protect, logout);
router.get('/me', protect, getMe);
router.put('/profile', protect, updateProfile);
router.put('/password', protect, changePassword);
router.post('/forgot-password', forgotPassword);
router.post('/reset-password/:token', resetPassword);

module.exports = router;
