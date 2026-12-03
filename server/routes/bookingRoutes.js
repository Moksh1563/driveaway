const express = require('express');
const router = express.Router();
const {
  createBooking, getMyBookings, getBookingById, cancelBooking,
  markPaymentComplete, getAllBookings, updateBookingStatus, deleteBooking,
  getWhatsAppInvoice, getInvoicePdf
} = require('../controllers/bookingController');
const { createRazorpayOrder, verifyRazorpayPayment } = require('../controllers/razorpayController');
const { protect } = require('../middleware/authMiddleware');
const { admin } = require('../middleware/adminMiddleware');

// NOTE: /my must come BEFORE /:id to avoid conflict
router.get('/my', protect, getMyBookings);
router.post('/', protect, createBooking);
router.get('/:id/whatsapp', protect, getWhatsAppInvoice);
router.get('/:id/invoice', protect, getInvoicePdf);
router.get('/:id', protect, getBookingById);
router.patch('/:id/cancel', protect, cancelBooking);
// Admin: record cash collected at the hub (customers pay online through Razorpay below)
router.patch('/:id/payment', protect, admin, markPaymentComplete);
// Razorpay test mode (when its keys are set): start a payment, then verify it with Razorpay
router.post('/:id/razorpay/order', protect, createRazorpayOrder);
router.post('/:id/razorpay/verify', protect, verifyRazorpayPayment);
// Admin routes
router.get('/', protect, admin, getAllBookings);
router.patch('/:id/status', protect, admin, updateBookingStatus);
router.delete('/:id', protect, admin, deleteBooking);

module.exports = router;
