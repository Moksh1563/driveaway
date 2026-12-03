const express = require('express');
const router = express.Router();
const { getPaymentConfig } = require('../controllers/razorpayController');

// Public: tells the website whether to open Razorpay Checkout or the simulated test checkout
router.get('/config', getPaymentConfig);

module.exports = router;
