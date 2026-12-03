const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema({
  invoiceNumber:      { type: String, unique: true },
  user:               { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  car:                { type: mongoose.Schema.Types.ObjectId, ref: 'Car', required: true },
  // Customer snapshot
  customerName:       { type: String },
  customerEmail:      { type: String },
  customerPhone:      { type: String },
  // Dates
  pickupDate:         { type: Date, required: true },
  returnDate:         { type: Date, required: true },
  pickupLocation:     { type: String },
  // Financials
  dailyRateSnapshot:  { type: Number },
  totalDays:          { type: Number },
  totalAmount:        { type: Number },
  discountAmount:     { type: Number, default: 0 },
  discountCode:       { type: String },
  discountClaimed:    { type: Boolean, default: false }, // this booking took one of the code's uses
  loyaltyPointsUsed:  { type: Number, default: 0 },
  loyaltyDiscount:    { type: Number, default: 0 },     // rupees taken off for loyaltyPointsUsed
  advancePayment:     { type: Number, default: 0 },
  // Loyalty points are earned when the trip is completed, once (older bookings earned them at creation)
  pointsAwarded:      { type: Boolean, default: false },
  loyaltyPointsEarned:{ type: Number, default: 0 },
  // Set by the server: 'Cash' (pay at pickup / collected at the hub), 'Online' (to be paid through
  // Razorpay) and 'Razorpay (...)' once paid. 'UPI', 'Card', 'Net Banking', 'Wallet' and the
  // 'Online test (...)' values of the old simulated checkout only exist on older bookings.
  paymentMethod:      { type: String, enum: ['Cash', 'Online', 'UPI', 'Net Banking', 'Card', 'Wallet', 'Online test', 'Online test (UPI)', 'Online test (CARD)', 'Online test (NETBANKING)', 'Online test (WALLET)',
    'Razorpay', 'Razorpay (UPI)', 'Razorpay (CARD)', 'Razorpay (NETBANKING)', 'Razorpay (WALLET)'], default: 'Cash' },
  paymentCompleted:   { type: Boolean, default: false },
  paymentCompletedAt: { type: Date },
  paymentId:          { type: String },                  // Razorpay pay_... id (older bookings: the simulated reference)
  razorpayOrderId:    { type: String },                  // latest Razorpay order made for this booking
  paidAmount:         { type: Number },                  // what was recorded as paid (= totalAmount)
  refundedAt:         { type: Date },                    // when a paid booking that was cancelled was refunded
  refundId:           { type: String },                  // Razorpay rfnd_... id (Razorpay payments only)
  refundStatus:       { type: String },                  // Razorpay's refund status, or 'failed' (refund it by hand)
  // Extra Razorpay payments that could not be kept (booking cancelled or already paid) and whose
  // automatic refund failed: refund these from the Razorpay dashboard
  unrefundedPayments: [{ _id: false, paymentId: String, amount: Number, reason: String, at: Date }],
  // Status
  status:             { type: String, enum: ['Pending', 'Confirmed', 'Completed', 'Cancelled'], default: 'Pending' },
  cancellationReason: { type: String },
  cancelledAt:        { type: Date },
  cancelledBy:        { type: String },
  // Driver details
  licenseNumber:      { type: String },
  dateOfBirth:        { type: Date },
  address:            { type: String },
  drivingExperience:  { type: Number },
  idProofType:        { type: String },
  idProofNumber:      { type: String },
  emergencyContact:   { type: String },
  emergencyPhone:     { type: String },
  specialRequirements:{ type: String },
  bookingNotes:       { type: String },
}, { timestamps: true });

// Indexes for "my bookings", overlap checks and admin listing
bookingSchema.index({ user: 1, createdAt: -1 });
bookingSchema.index({ car: 1, status: 1, pickupDate: 1, returnDate: 1 });
bookingSchema.index({ status: 1, createdAt: -1 });
bookingSchema.index({ createdAt: -1 });
// Unpaid-booking cap and per-user discount checks
bookingSchema.index({ user: 1, status: 1, paymentCompleted: 1, returnDate: 1 });

module.exports = mongoose.model('Booking', bookingSchema);
