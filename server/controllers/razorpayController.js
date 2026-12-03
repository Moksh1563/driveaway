/**
 * Razorpay test-mode checkout for unpaid bookings.
 *  1. POST /api/bookings/:id/razorpay/order  - the server makes an order for the booking's total
 *  2. the browser opens Razorpay Checkout with that order; the customer pays (test card, UPI, ...)
 *  3. POST /api/bookings/:id/razorpay/verify - the server checks the signature and asks Razorpay
 *     itself what was paid before it marks the booking paid. Nothing the browser says about the
 *     amount or the status is trusted.
 */
const handleError = require('../utils/handleError');
const Booking = require('../models/Booking');
const { todayStart } = require('../utils/dates');
const { bookingView, recordPayment } = require('../utils/bookingLifecycle');
const {
  RazorpayError, razorpayEnabled, keyId, createOrder, fetchOrder, fetchPayment, orderPayments,
  capturePayment, refundPayment, verifySignature, methodLabel,
} = require('../utils/razorpay');

const RAZORPAY_ID_RE = /^(order|pay)_[A-Za-z0-9]{6,40}$/;
const paiseOf = (booking) => Math.round(Number(booking.totalAmount) * 100);

/** Razorpay problems become a 502 with Razorpay's own description; everything else goes to handleError. */
const sendError = (res, error) => {
  if (error instanceof RazorpayError) {
    console.error('Razorpay:', error.status, error.code || '', error.message);
    const status = error.code === 'NOT_CONFIGURED' ? 503 : 502;
    return res.status(status).json({ code: 'PAYMENT_GATEWAY', message: `Razorpay: ${error.message}` });
  }
  return handleError(res, error);
};

/** The caller's own booking, or an error response already sent (returns null). */
const ownBooking = async (req, res) => {
  const booking = await Booking.findById(req.params.id);
  if (!booking) {
    res.status(404).json({ message: 'Booking not found' });
    return null;
  }
  if (booking.user.toString() !== req.user.id) {
    res.status(403).json({ message: 'Not authorized' });
    return null;
  }
  return booking;
};

/**
 * Record a captured Razorpay payment on the booking, once. A payment that cannot be kept (the booking
 * was cancelled, or is already paid by another payment) is refunded straight away.
 * @returns {Promise<{booking?: object, refunded?: boolean, message?: string}>}
 */
const settlePayment = async (booking, payment) => {
  if (booking.paymentCompleted && booking.paymentId === payment.id) return { booking };
  // Give the money back; if Razorpay refuses, keep a note on the booking so it can be refunded by hand
  const refundBack = async (reason) => {
    try {
      await refundPayment(payment.id, payment.amount);
      return { refunded: true, message: `${reason}, so the payment has been refunded.` };
    } catch (err) {
      console.error(`Razorpay payment ${payment.id} for booking ${booking._id} could not be refunded:`, err.message);
      await Booking.updateOne({ _id: booking._id }, {
        $push: { unrefundedPayments: { paymentId: payment.id, amount: payment.amount / 100, reason, at: new Date() } },
      });
      return { refunded: false, message: `${reason}. The automatic refund did not go through; we have noted it and will refund you.` };
    }
  };
  if (booking.status === 'Cancelled') return refundBack('This booking was cancelled');
  if (booking.paymentCompleted) return refundBack('This booking was already paid');
  // Never keep a payment for another amount than the booking costs
  if (payment.amount !== paiseOf(booking)) return refundBack('The amount paid does not match the booking total');

  const updated = await recordPayment(booking, {
    paymentMethod: methodLabel(payment.method),
    paymentId: payment.id,
    razorpayOrderId: payment.order_id,
  });
  if (updated) return { booking: updated };
  // Something changed meanwhile (paid in another tab, cancelled): look again
  const fresh = await Booking.findById(booking._id);
  if (!fresh) return { refunded: false, message: 'Booking not found' };
  if (fresh.paymentCompleted && fresh.paymentId === payment.id) return { booking: fresh };
  return settlePayment(fresh, payment);
};

/** A captured payment (capturing an authorized one first). Null if it is not paid. */
const capturedPayment = async (payment) => {
  if (payment.status === 'captured') return payment;
  if (payment.status === 'authorized') return capturePayment(payment.id, payment.amount);
  return null;
};

// @desc   Which checkout the site uses. keyId is Razorpay's public key id (safe to show).
// @route  GET /api/payments/config
exports.getPaymentConfig = (req, res) => {
  res.set('Cache-Control', 'no-cache');
  const on = razorpayEnabled();
  res.json({ razorpay: on, keyId: on ? keyId() : null });
};

// @desc   Start a Razorpay payment for the caller's unpaid booking
// @route  POST /api/bookings/:id/razorpay/order
exports.createRazorpayOrder = async (req, res) => {
  try {
    if (!razorpayEnabled()) return res.status(503).json({ message: 'Razorpay is not set up on this server' });
    const booking = await ownBooking(req, res);
    if (!booking) return undefined;
    if (booking.paymentCompleted) return res.json({ alreadyPaid: true, booking: bookingView(booking) });
    if (booking.status !== 'Pending') return res.status(400).json({ message: 'Only bookings waiting for payment can be paid' });
    if (booking.returnDate <= todayStart()) return res.status(400).json({ message: 'This booking has ended and can no longer be paid online' });
    if (paiseOf(booking) < 100) return res.status(400).json({ message: 'There is nothing to pay online for this booking' });

    // One order per booking, reused by every checkout (two tabs pay the same order, so no payment is
    // ever left on an order nobody looks at). An earlier checkout may also have been paid without
    // coming back here (tab closed): keep that payment.
    let order = null;
    if (booking.razorpayOrderId) {
      const earlier = (await orderPayments(booking.razorpayOrderId)).find((p) => ['captured', 'authorized'].includes(p.status));
      const paid = earlier && await capturedPayment(earlier);
      if (paid) {
        const result = await settlePayment(booking, paid);
        if (result.booking) return res.json({ alreadyPaid: true, booking: bookingView(result.booking) });
      }
      const existing = await fetchOrder(booking.razorpayOrderId);
      if (existing.amount === paiseOf(booking) && existing.status !== 'paid') order = existing;
    }
    if (!order) {
      order = await createOrder(booking.totalAmount, booking.invoiceNumber || booking._id, {
        bookingId: String(booking._id),
        invoiceNumber: booking.invoiceNumber || '',
      });
      await Booking.updateOne({ _id: booking._id, paymentCompleted: false }, { $set: { razorpayOrderId: order.id } });
    }

    res.json({
      keyId: keyId(),
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      description: `Driveaway booking ${booking.invoiceNumber || ''}`.trim(),
      prefill: { name: booking.customerName || '', email: booking.customerEmail || '', contact: booking.customerPhone || '' },
    });
  } catch (error) {
    sendError(res, error);
  }
};

// @desc   Finish a Razorpay payment: verify it with Razorpay, then mark the booking paid
// @route  POST /api/bookings/:id/razorpay/verify
exports.verifyRazorpayPayment = async (req, res) => {
  try {
    if (!razorpayEnabled()) return res.status(503).json({ message: 'Razorpay is not set up on this server' });
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
    if (![orderId, paymentId].every((v) => typeof v === 'string' && RAZORPAY_ID_RE.test(v)) || typeof signature !== 'string') {
      return res.status(400).json({ message: 'Payment details are missing' });
    }
    const booking = await ownBooking(req, res);
    if (!booking) return undefined;
    // Proves the order and payment ids came from Razorpay Checkout for this account's secret
    if (!verifySignature(orderId, paymentId, signature)) {
      return res.status(400).json({ code: 'BAD_SIGNATURE', message: 'This payment could not be verified' });
    }

    // Ask Razorpay what was actually paid, and for which booking
    const [order, payment] = await Promise.all([fetchOrder(orderId), fetchPayment(paymentId)]);
    const forThisBooking = order.notes?.bookingId === String(booking._id) && payment.order_id === orderId;
    if (!forThisBooking) return res.status(400).json({ message: 'This payment belongs to a different booking' });
    if (payment.currency !== 'INR' || payment.amount !== order.amount) {
      return res.status(400).json({ message: 'The amount paid does not match this booking' });
    }
    const paid = await capturedPayment(payment);
    if (!paid) return res.status(402).json({ message: 'Razorpay has not received this payment' });

    const result = await settlePayment(booking, paid);
    if (!result.booking) return res.status(409).json({ code: 'PAYMENT_REFUNDED', message: result.message });
    res.json(bookingView(result.booking));
  } catch (error) {
    sendError(res, error);
  }
};
