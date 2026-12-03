import { useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { getPaymentConfig, payWithRazorpay } from '../../api/payments';

const UNAVAILABLE = 'Online payment is not available right now. You can pay at pickup instead.';

/**
 * Pays an existing unpaid booking through Razorpay Checkout (test mode). The server makes the order
 * and verifies the payment with Razorpay before the booking counts as paid. Renders nothing itself:
 * Razorpay draws its own modal. onPaid(updatedBooking) runs once the booking is paid; onClose runs
 * when the customer leaves without paying (after a failed attempt, with the reason shown), or when
 * online payment is not available.
 */
export default function PayBookingModal({ booking, onClose, onPaid }) {
  // The callbacks change on every render of the page; Razorpay calls back much later
  const callbacks = useRef({ onClose, onPaid });
  useEffect(() => { callbacks.current = { onClose, onPaid }; }, [onClose, onPaid]);

  // Open Checkout once per booking (StrictMode runs effects twice in development)
  const startedFor = useRef(null);
  const bookingId = booking?._id;
  useEffect(() => {
    if (!bookingId) { startedFor.current = null; return; }
    if (startedFor.current === bookingId) return;
    startedFor.current = bookingId;
    const opening = toast.loading('Opening Razorpay…');

    getPaymentConfig()
      .then(({ razorpay }) => {
        if (!razorpay) throw new Error(UNAVAILABLE);
        return payWithRazorpay(bookingId, {
          // Razorpay's modal covers the page, so the loading note would only show once it closes
          onOpen: () => toast.dismiss(opening),
          onVerifying: () => toast.loading('Confirming your payment…', { id: opening }),
        });
      })
      .then((result) => {
        toast.dismiss(opening);
        if (result.paid) {
          toast.success('Payment received');
          callbacks.current.onPaid?.(result.paid);
          return;
        }
        // A failed attempt is reported inside Checkout, which covers any toast; repeat it here
        if (result.failure) toast.error(`Payment failed: ${result.failure}`, { duration: 6000 });
        callbacks.current.onClose?.();
      })
      .catch((err) => {
        toast.error(err.response?.data?.message || err.message || 'Payment failed. Please try again.', { id: opening });
        callbacks.current.onClose?.();
      })
      .finally(() => { startedFor.current = null; });
    // toast ids and callbacks are read through refs; only a new booking starts a new payment
  }, [bookingId]);

  return null;
}
