const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const { getCars, getCarById, createCar, updateCar, deleteCar, changeCarStatus, subscribeCarAlert } = require('../controllers/carController');
const { recognizeCarFromPhoto } = require('../controllers/carRecognitionController');
const { protect, optionalProtect } = require('../middleware/authMiddleware');
const { admin } = require('../middleware/adminMiddleware');

// Signed-in admins get the full car shape (the admin editor fills its form from this list)
router.get('/', optionalProtect, getCars);
router.get('/:id', getCarById);
router.post('/', protect, admin, createCar);
// Each recognition uses the free Gemini tier's daily allowance: 30 per admin per 15 minutes, counted after sign-in
// is checked, so nobody else on the admin's network can use up the allowance
const recognizeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `recognize:${req.user._id}`,
  message: { message: 'Too many car recognitions. Please try again in a few minutes.' },
});
router.post('/recognize', protect, admin, recognizeLimiter, recognizeCarFromPhoto);
router.put('/:id', protect, admin, updateCar);
router.delete('/:id', protect, admin, deleteCar);
router.patch('/:id/status', protect, admin, changeCarStatus);
router.post('/:id/notify', optionalProtect, subscribeCarAlert);

module.exports = router;

