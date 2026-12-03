import { istDay, todayIST } from './dates';

const METHOD_LABELS = { UPI: 'UPI', CARD: 'Card', NETBANKING: 'Net banking', WALLET: 'Wallet' };

/**
 * Readable payment method. Paid online bookings are stored as 'Razorpay (UPI)' and so on (older
 * ones as 'Online test (...)'); customers and admins see just the method, e.g. 'UPI'.
 */
export const paymentLabel = (method) => {
  if (!method) return 'Online';
  const m = /^(?:Online test|Razorpay)\s*\((\w+)\)$/i.exec(method);
  if (m) return METHOD_LABELS[m[1].toUpperCase()] || m[1];
  if (/^(?:Online test|Razorpay)$/i.test(method)) return 'Online';
  return method;
};

/** Payment reference as shown to people: bookings paid before references changed read 'pay_TEST_...'. */
export const paymentRef = (id) => (id ? String(id).trim().replace(/^pay_TEST_/i, 'pay_') : '');

/**
 * The refund of a cancelled, paid booking: 'refunded' once it went through, 'failed' when Razorpay
 * refused it (to be refunded by hand from the Razorpay dashboard), 'due' while it is still owed.
 * Null for a booking with nothing to refund.
 */
export const refundState = (booking) => {
  if (booking?.status !== 'Cancelled' || !booking?.paymentCompleted) return null;
  if (booking.refundedAt) return 'refunded';
  return booking.refundStatus === 'failed' ? 'failed' : 'due';
};

/**
 * Where a booking's money stands, worded for customers. A paid booking that was cancelled reads
 * as refunded (or refund due) rather than "paid".
 * tone: 'ok' | 'warn' | 'muted'
 */
export const paymentStatus = (booking) => {
  const paid = Boolean(booking?.paymentCompleted);
  if (booking?.status === 'Cancelled') {
    if (!paid) return { label: 'Not charged', tone: 'muted' };
    return refundState(booking) === 'refunded' ? { label: 'Refunded', tone: 'muted' } : { label: 'Refund due', tone: 'warn' };
  }
  if (paid) return { label: 'Paid', tone: 'ok' };
  return booking?.paymentMethod === 'Cash'
    ? { label: 'Pay at pickup', tone: 'warn' }
    : { label: 'Payment due', tone: 'warn' };
};

export const PAYMENT_TONE = { ok: 'text-ok', warn: 'text-warn', muted: 'text-muted' };

// Stored booking dates are IST calendar days; compare them as days, the way the server does
const afterToday = (value) => Boolean(value) && istDay(value) > todayIST();

/**
 * The server accepts an online payment only for an unpaid Pending booking whose trip has not ended.
 * Bookings from the API carry the server's own answer (canPay); it is used when present.
 */
export const canPayOnline = (booking) => {
  if (!booking) return false;
  if (typeof booking.canPay === 'boolean') return booking.canPay;
  return !booking.paymentCompleted && booking.status === 'Pending' && afterToday(booking.returnDate);
};

/** Customers can cancel a Pending or Confirmed booking before its pickup day (server: canCancel). */
export const canCancel = (booking) => {
  if (!booking) return false;
  if (typeof booking.canCancel === 'boolean') return booking.canCancel;
  return ['Pending', 'Confirmed'].includes(booking.status) && afterToday(booking.pickupDate);
};
