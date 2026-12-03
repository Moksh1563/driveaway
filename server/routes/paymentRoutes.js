const express = require('express');
const router = express.Router();
const { getPaymentConfig } = require('../controllers/razorpayController');

// Public: tells the website whether online payment (Razorpay Checkout) is available
router.get('/config', getPaymentConfig);

module.exports = router;
