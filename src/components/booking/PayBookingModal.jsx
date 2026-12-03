import React, { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../../api/axios';
import { getPaymentConfig, payWithRazorpay } from '../../api/payments';
import { useAuth } from '../../context/AuthContext';
import TestCheckoutModal from '../payment/TestCheckoutModal';

/**
 * Pays an existing unpaid booking. With Razorpay set up on the server this opens Razorpay Checkout
 * (test mode) and the server verifies the payment with Razorpay; otherwise it opens the simulated
 * Driveaway test checkout (PATCH /bookings/:id/payment with the chosen method). Either way the
 * server records the payment and makes the reference. onPaid(updatedBooking) runs once the booking is
 * paid; onClose runs when the customer leaves without paying (or the payment fails).
 */
export default function PayBookingModal({ booking, onClose, onPaid }) {
  const { user } = useAuth();
  const [config, setConfig] = useState(null); // null until the server says which checkout to use
  // Keep showing the last booking's amount while the checkout animates closed
  const last = useRef(booking);
  if (booking) last.current = booking;
  const shown = booking || last.current;
  const id = shown?._id;

  // The callbacks change on every render of the page; Razorpay calls back much later
  const callbacks = useRef({ onClose, onPaid });
  useEffect(() => { callbacks.current = { onClose, onPaid }; }, [onClose, onPaid]);

  useEffect(() => {
    let live = true;
    getPaymentConfig().then((c) => { if (live) setConfig(c); });
    return () => { live = false; };
  }, []);

  const razorpay = config?.razorpay === true;

  // Razorpay: open Checkout once per booking (StrictMode runs effects twice in development)
  const startedFor = useRef(null);
  const bookingId = booking?._id;
  useEffect(() => {
    if (!bookingId) { startedFor.current = null; return; }
    if (!razorpay || startedFor.current === bookingId) return;
    startedFor.current = bookingId;
    const opening = toast.loading('Opening Razorpay…');
    payWithRazorpay(bookingId, {
      onVerifying: () => toast.loading('Confirming your payment…', { id: opening }),
      onFailed: (message) => toast.error(`Payment failed: ${message}`),
    })
      .then((result) => {
        toast.dismiss(opening);
        if (result.paid) {
          toast.success('Payment received');
          callbacks.current.onPaid?.(result.paid);
        } else {
          callbacks.current.onClose?.();
        }
      })
      .catch((err) => {
        toast.error(err.response?.data?.message || err.message || 'Payment failed. Please try again.', { id: opening });
        callbacks.current.onClose?.();
      })
      .finally(() => { startedFor.current = null; });
    // toast ids and callbacks are read through refs; only a new booking starts a new payment
  }, [bookingId, razorpay]);

  const pay = useCallback(async ({ method }) => {
    const { data } = await api.patch(`/bookings/${id}/payment`, { method });
    return data;
  }, [id]);

  return (
    <TestCheckoutModal
      isOpen={Boolean(booking) && config !== null && !razorpay}
      onClose={onClose}
      amount={shown?.totalAmount || 0}
      customerName={shown?.customerName || user?.name || ''}
      onPaymentSuccess={pay}
      onComplete={onPaid}
    />
  );
}
