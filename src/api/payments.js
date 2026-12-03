/**
 * Online payments through Razorpay Checkout (test mode: no real money moves). Without Razorpay keys
 * on the server, online payment is off and bookings are paid at pickup. The server checks every
 * Razorpay payment with Razorpay before it counts.
 */
import api from './axios';

const CHECKOUT_SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';

let configRequest = null;
/** { razorpay: boolean, keyId } from the server, fetched once (a failed fetch is tried again next time). */
export const getPaymentConfig = () => {
  configRequest ||= api.get('/payments/config')
    .then(({ data }) => ({ razorpay: Boolean(data?.razorpay), keyId: data?.keyId || null }))
    .catch(() => {
      configRequest = null;
      return { razorpay: false, keyId: null };
    });
  return configRequest;
};

let scriptRequest = null;
/** Load Razorpay Checkout's script once; resolves with window.Razorpay. */
const loadCheckout = () => {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  scriptRequest ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = CHECKOUT_SCRIPT;
    script.async = true;
    script.onload = () => (window.Razorpay ? resolve(window.Razorpay) : reject(new Error('Razorpay Checkout did not load.')));
    script.onerror = () => {
      scriptRequest = null;
      script.remove();
      reject(new Error('Could not load Razorpay Checkout. Check your connection and try again.'));
    };
    document.body.appendChild(script);
  });
  return scriptRequest;
};

/**
 * Pay one booking with Razorpay Checkout.
 * @param {string} bookingId
 * @param {{ onOpen?: () => void, onVerifying?: () => void }} [hooks] onOpen runs once Checkout is
 *   opening; onVerifying once Razorpay hands the payment back for the server to verify
 * @returns {Promise<{paid: object}|{closed: true, failure: string|null}>} the paid booking, or closed
 *   when the customer left Checkout without paying, with the last failed attempt's reason (Checkout
 *   shows it while open and offers a retry; its modal covers anything the page shows meanwhile).
 *   Rejects with the server's (or Razorpay's) error.
 */
export async function payWithRazorpay(bookingId, { onOpen, onVerifying } = {}) {
  const [Razorpay, { data: order }] = await Promise.all([
    loadCheckout(),
    api.post(`/bookings/${bookingId}/razorpay/order`),
  ]);
  if (order.alreadyPaid) return { paid: order.booking };

  return new Promise((resolve, reject) => {
    let handedBack = false;
    let failure = null;
    const checkout = new Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amount,
      currency: order.currency,
      name: 'Driveaway',
      description: order.description,
      prefill: order.prefill,
      theme: { color: '#0C0C0D' },
      // Razorpay calls this after a successful payment; the server verifies it before it counts
      handler: async (response) => {
        handedBack = true;
        onVerifying?.();
        try {
          const { data } = await api.post(`/bookings/${bookingId}/razorpay/verify`, {
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
          });
          resolve({ paid: data });
        } catch (err) {
          reject(err);
        }
      },
      modal: {
        // A failed attempt stays inside Checkout (it offers a retry); closing it means "not now"
        ondismiss: () => { if (!handedBack) resolve({ closed: true, failure }); },
      },
    });
    checkout.on('payment.failed', (response) => {
      failure = response?.error?.description || 'The payment did not go through. Try again or use another method.';
    });
    checkout.open();
    onOpen?.();
  });
}
