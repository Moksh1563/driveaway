/**
 * Booking status changes and their side effects, in one place so the customer's
 * cancel, the admin's cancel and the admin's complete all behave the same.
 * Every change is a conditional update on the current status, so it can only happen once.
 */
const Booking = require('../models/Booking');
const User = require('../models/User');
const { releaseDiscountUse } = require('./discounts');
const { triggerCarAvailabilityAlerts } = require('./carAlertService');
const { ACTIVE_BOOKING_STATUSES } = require('./carAvailability');
const { todayStart } = require('./dates');
const { refundPayment } = require('./razorpay');
const { sendPaymentReceivedEmail } = require('./emailService');

// Admin transitions. Completed and Cancelled are final.
const NEXT_STATUSES = {
  Pending: ['Confirmed', 'Cancelled'],
  Confirmed: ['Completed', 'Cancelled'],
  Completed: [],
  Cancelled: [],
};

const allowedNextStatuses = (status) => NEXT_STATUSES[status] || [];

// 1 point per ₹100 of the final total, earned when the trip is completed
const pointsFor = (totalAmount) => Math.max(0, Math.floor((Number(totalAmount) || 0) / 100));

const toPlain = (booking) => (booking && typeof booking.toObject === 'function' ? booking.toObject() : { ...booking });

/**
 * Booking as sent to clients: the stored fields plus what can happen next.
 *  allowedNextStatuses - admin transitions from the current status
 *  canCancel           - the customer may still cancel (active and pickup is after today)
 *  canPay              - the customer may still pay online (Razorpay)
 */
const bookingView = (booking, today = todayStart()) => {
  if (!booking) return booking;
  const obj = toPlain(booking);
  const active = ACTIVE_BOOKING_STATUSES.includes(obj.status);
  obj.allowedNextStatuses = allowedNextStatuses(obj.status);
  obj.canCancel = active && new Date(obj.pickupDate) > today;
  obj.canPay = obj.status === 'Pending' && !obj.paymentCompleted && new Date(obj.returnDate) > today;
  return obj;
};

/** Paid through Razorpay (not cash, not an older simulated-checkout or imported booking)? */
const paidWithRazorpay = (booking) => Boolean(
  booking.razorpayOrderId && booking.paymentId && /^Razorpay/.test(String(booking.paymentMethod || ''))
);

/**
 * Refund a cancelled booking's payment. Razorpay payments get a real (test mode) refund; cash and
 * older simulated payments are just recorded as refunded. A failed Razorpay refund is stored as
 * refundStatus 'failed' (and refundedAt left empty) so it can be refunded from the Razorpay dashboard.
 */
const refundBooking = async (booking) => {
  const set = { refundedAt: new Date() };
  if (paidWithRazorpay(booking)) {
    try {
      const paise = Math.round(Number(booking.paidAmount ?? booking.totalAmount) * 100);
      const refund = await refundPayment(booking.paymentId, paise);
      Object.assign(set, { refundId: refund.id, refundStatus: refund.status || 'processed' });
    } catch (err) {
      await Booking.updateOne({ _id: booking._id }, { $set: { refundStatus: 'failed' } });
      booking.refundStatus = 'failed';
      throw err;
    }
  }
  const res = await Booking.updateOne({ _id: booking._id, refundedAt: null }, { $set: set });
  Object.assign(booking, set);
  return res;
};

/**
 * Mark an unpaid booking paid, once. `payment` is { paymentMethod, paymentId?, razorpayOrderId? }.
 * A Pending booking becomes Confirmed. Only one call can turn the booking paid (conditional update);
 * the others get null. The paid invoice is emailed by the call that succeeds.
 * @returns {Promise<Document|null>}
 */
const recordPayment = async (booking, payment, extraFilter = {}) => {
  const set = {
    paymentCompleted: true,
    paymentCompletedAt: new Date(),
    paidAmount: booking.totalAmount,
    ...payment,
  };
  if (booking.status === 'Pending') set.status = 'Confirmed';
  const updated = await Booking.findOneAndUpdate(
    { _id: booking._id, paymentCompleted: false, status: booking.status, ...extraFilter },
    { $set: set },
    { new: true }
  );
  if (updated) {
    Booking.findById(updated._id)
      .populate('car', 'name company type dailyRate')
      .populate('user', 'name email phone')
      .then((full) => sendPaymentReceivedEmail({ booking: full, car: full.car, user: full.user }))
      .catch((err) => console.error('Email send error:', err));
  }
  return updated;
};

/**
 * Refund points, give back the discount use, mark a paid booking refunded, tell waiting customers.
 * The booking is already Cancelled when this runs, so each step runs on its own: one failing does
 * not skip the others or tell the customer the cancellation failed. A failed step is logged with
 * the booking id so it can be put right by hand.
 */
const applyCancellationEffects = async (booking) => {
  const steps = [];
  if (booking.loyaltyPointsUsed > 0) {
    steps.push(['points refund', User.updateOne({ _id: booking.user }, { $inc: { loyaltyPoints: booking.loyaltyPointsUsed } })]);
  }
  if (booking.discountCode && booking.discountClaimed) {
    steps.push(['discount release', releaseDiscountUse(booking.discountCode)]);
  }
  if (booking.paymentCompleted && !booking.refundedAt) {
    steps.push(['refund', refundBooking(booking)]);
  }
  const results = await Promise.allSettled(steps.map(([, work]) => work));
  results.forEach((r, i) => {
    if (r.status === 'rejected') console.error(`Cancellation of booking ${booking._id}: ${steps[i][0]} failed`, r.reason);
  });
  triggerCarAvailabilityAlerts(booking.car).catch((err) => console.error(err));
  return booking;
};

/**
 * Cancel a booking that matches `filter` and is still Pending/Confirmed, then apply the effects.
 * @returns {Promise<Document|null>} the cancelled booking, or null if nothing matched
 */
const cancelBooking = async (filter, { reason, cancelledBy } = {}) => {
  const booking = await Booking.findOneAndUpdate(
    { $and: [filter, { status: { $in: ACTIVE_BOOKING_STATUSES } }] },
    {
      $set: {
        status: 'Cancelled',
        cancellationReason: (typeof reason === 'string' && reason.trim() ? reason.trim() : 'Cancelled').slice(0, 300),
        cancelledAt: new Date(),
        cancelledBy: String(cancelledBy || '').slice(0, 120),
      },
    },
    { new: true }
  );
  if (!booking) return null;
  await applyCancellationEffects(booking);
  return booking;
};

/**
 * Cancel pay-at-pickup no-shows: bookings still Pending and unpaid after their pickup day has passed.
 * Nobody came to pay, so the car is released for others, and points and discount uses go back
 * the same way as any other cancellation. The server runs this at startup and every hour.
 * @returns {Promise<number>} how many bookings were cancelled
 */
const expireUnpaidNoShows = async () => {
  const unpaidPastPickup = { status: 'Pending', paymentCompleted: false, pickupDate: { $lt: todayStart() } };
  const stale = await Booking.find(unpaidPastPickup).select('_id').limit(500).lean();
  let cancelled = 0;
  for (const { _id } of stale) {
    // The filter is checked again inside cancelBooking, so a booking paid in the meantime is left alone
    const done = await cancelBooking({ _id, ...unpaidPastPickup }, {
      reason: 'Not paid or picked up by the pickup date',
      cancelledBy: 'System',
    }).catch((err) => console.error(`Expiring unpaid booking ${_id} failed:`, err.message));
    if (done) cancelled += 1;
  }
  return cancelled;
};

/** Pending -> Confirmed. */
const confirmBooking = (bookingId) =>
  Booking.findOneAndUpdate({ _id: bookingId, status: 'Pending' }, { $set: { status: 'Confirmed' } }, { new: true });

/**
 * Confirmed -> Completed. An unpaid booking is recorded as cash collected at the hub,
 * and the loyalty points are credited (once; older bookings got theirs when they were made).
 * @returns {Promise<Document|null>} the completed booking, or null if it was not Confirmed
 */
const completeBooking = async (bookingId) => {
  let booking = await Booking.findOneAndUpdate(
    { _id: bookingId, status: 'Confirmed' },
    { $set: { status: 'Completed' } },
    { new: true }
  );
  if (!booking) return null;

  if (!booking.paymentCompleted) {
    const paid = await Booking.findOneAndUpdate(
      { _id: booking._id, paymentCompleted: false },
      { $set: { paymentCompleted: true, paymentMethod: 'Cash', paidAmount: booking.totalAmount, paymentCompletedAt: new Date() } },
      { new: true }
    );
    if (paid) booking = paid;
  }

  // pointsAwarded: false is only stored on bookings made since points moved to completion,
  // so older bookings (which earned points at creation) never get them twice
  const points = pointsFor(booking.totalAmount);
  const awarded = await Booking.findOneAndUpdate(
    { _id: booking._id, pointsAwarded: false },
    { $set: { pointsAwarded: true, loyaltyPointsEarned: points } },
    { new: true }
  );
  if (awarded) {
    booking = awarded;
    if (points > 0) {
      // The trip is already Completed, so a failed credit must not become an error for the admin
      // (a retry would be refused); log it with the booking id so the points can be added by hand
      await User.updateOne({ _id: booking.user }, { $inc: { loyaltyPoints: points } }).catch((err) =>
        console.error(`Completion of booking ${booking._id}: crediting ${points} points failed`, err));
    }
  }

  triggerCarAvailabilityAlerts(booking.car).catch((err) => console.error(err));
  return booking;
};

module.exports = {
  NEXT_STATUSES,
  allowedNextStatuses,
  pointsFor,
  bookingView,
  applyCancellationEffects,
  refundBooking,
  recordPayment,
  cancelBooking,
  expireUnpaidNoShows,
  confirmBooking,
  completeBooking,
};
