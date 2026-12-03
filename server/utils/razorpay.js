/**
 * Razorpay (test mode) through its REST API: https://razorpay.com/docs/api/
 * Turned on by RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in the environment; without them online
 * payment is off and customers can only pay at pickup. The secret never leaves the server.
 * Amounts are in paise (₹1 = 100).
 */
const crypto = require('crypto');

const API = 'https://api.razorpay.com/v1';
const TIMEOUT_MS = 15000;

const keyId = () => (process.env.RAZORPAY_KEY_ID || '').trim();
const keySecret = () => (process.env.RAZORPAY_KEY_SECRET || '').trim();

/** Test keys start with rzp_test_. Live keys are ignored, so this demo can never take real money. */
const isTestKey = () => keyId().startsWith('rzp_test_');

/** True when both keys are set and they are test keys. */
const razorpayEnabled = () => Boolean(keyId() && keySecret() && isTestKey());

/** One line for the server log at start-up: what payments will use, and why. */
const razorpayStatus = () => {
  if (!keyId() && !keySecret()) return '⚠️  Payments: online payment OFF, pay at pickup only (no Razorpay keys set)';
  if (!keyId() || !keySecret()) return '⚠️  Payments: online payment OFF (set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET)';
  if (!isTestKey()) return '⚠️  Payments: online payment OFF (RAZORPAY_KEY_ID is not a rzp_test_ key; live keys are not used)';
  return 'Payments: Razorpay test mode';
};

class RazorpayError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'RazorpayError';
    this.status = status;
    this.code = code;
  }
}

/** Call the Razorpay API. Throws RazorpayError with Razorpay's own description on failure. */
const request = async (method, path, body) => {
  if (!razorpayEnabled()) throw new RazorpayError('Razorpay is not configured', 503, 'NOT_CONFIGURED');
  const auth = Buffer.from(`${keyId()}:${keySecret()}`).toString('base64');
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new RazorpayError(`Could not reach Razorpay: ${err.message}`, 502, 'UNREACHABLE');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const description = data?.error?.description || `Razorpay answered ${res.status}`;
    throw new RazorpayError(description, res.status, data?.error?.code);
  }
  return data;
};

/** Create an order for `amountRupees` (whole rupees). receipt: up to 40 characters. */
const createOrder = (amountRupees, receipt, notes = {}) => request('POST', '/orders', {
  amount: Math.round(amountRupees * 100),
  currency: 'INR',
  receipt: String(receipt).slice(0, 40),
  payment_capture: true,
  notes,
});

const fetchOrder = (orderId) => request('GET', `/orders/${encodeURIComponent(orderId)}`);
const fetchPayment = (paymentId) => request('GET', `/payments/${encodeURIComponent(paymentId)}`);

/** The payments made against an order. */
const orderPayments = async (orderId) => {
  const data = await request('GET', `/orders/${encodeURIComponent(orderId)}/payments`);
  return Array.isArray(data.items) ? data.items : [];
};

const capturePayment = (paymentId, amountPaise) => request('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, {
  amount: amountPaise,
  currency: 'INR',
});

/** Refund a captured payment in full (or `amountPaise` of it). */
const refundPayment = (paymentId, amountPaise) => request(
  'POST',
  `/payments/${encodeURIComponent(paymentId)}/refund`,
  amountPaise ? { amount: amountPaise } : {}
);

/** Checkout's signature: HMAC-SHA256 of "order_id|payment_id" with the key secret, as hex. */
const verifySignature = (orderId, paymentId, signature, secret = keySecret()) => {
  if (![orderId, paymentId, signature, secret].every((v) => typeof v === 'string' && v)) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** "Razorpay (UPI)" etc. for the payment's method; plain "Razorpay" for anything else (EMI, pay later). */
const METHOD_LABELS = { upi: 'UPI', card: 'CARD', netbanking: 'NETBANKING', wallet: 'WALLET' };
const methodLabel = (method) => (METHOD_LABELS[method] ? `Razorpay (${METHOD_LABELS[method]})` : 'Razorpay');

module.exports = {
  RazorpayError,
  razorpayEnabled,
  razorpayStatus,
  keyId,
  createOrder,
  fetchOrder,
  fetchPayment,
  orderPayments,
  capturePayment,
  refundPayment,
  verifySignature,
  methodLabel,
};
