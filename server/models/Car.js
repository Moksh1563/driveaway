const mongoose = require('mongoose');

const carSchema = new mongoose.Schema({
  name:             { type: String, required: true },
  company:          { type: String, required: true },
  type:             { type: String, enum: ['Sedan', 'SUV', 'Hatchback', 'Luxury', 'Sports', 'Electric', 'Hypercar', 'Supercar'], required: true },
  yearModel:        {
    type: Number,
    min: [1900, 'Model year must be 1900 or later'],
    validate: { validator: (v) => v == null || v <= new Date().getFullYear() + 2, message: 'Model year is too far in the future' },
  },
  dailyRate:        { type: Number, required: [true, 'Daily rate is required'], min: [1, 'Daily rate must be at least ₹1'] },
  // 'Available' for every car the admin manages through maintenance dates below. A stored
  // 'Maintenance' without dates (older data) means off the road until further notice; 'Rented' is
  // only kept for older data and counts as 'Available'. Bookings decide when a car is out on a trip.
  status:           { type: String, enum: ['Available', 'Rented', 'Maintenance'], default: 'Available' },
  // Maintenance window set by the admin: India calendar days stored as UTC midnight, both days
  // included (from 5 Dec to 9 Dec blocks 5-9 Dec; a trip can start on 10 Dec). Both or neither.
  maintenanceFrom:  { type: Date, default: null },
  maintenanceTo:    { type: Date, default: null },
  fuelType:         { type: String, enum: ['Petrol', 'Diesel', 'Electric', 'Hybrid'], default: 'Petrol' },
  transmission:     { type: String, enum: ['Manual', 'Automatic'], default: 'Manual' },
  seats:            { type: Number, default: 5, min: [1, 'Seats must be at least 1'] },
  luggage:          { type: String, enum: ['Small', 'Medium', 'Large'], default: 'Medium' },
  mileage:          { type: String, default: '' },
  kilometersDriven: { type: Number, default: 0, min: [0, 'Kilometres driven cannot be negative'] },
  description:      { type: String, default: '' },
  images: {
    main: { type: String, default: '' },
    img1: { type: String, default: '' },
    img2: { type: String, default: '' },
    img3: { type: String, default: '' },
    img4: { type: String, default: '' },
  },
  // Photo credits (author + licence) for images from Wikimedia Commons, shown on the car page
  imageCredits: [{
    _id: false,
    url:     { type: String },
    author:  { type: String },
    license: { type: String },
    source:  { type: String },
  }],
  averageRating:  { type: Number, default: 0 },
  totalReviews:   { type: Number, default: 0 },
  // Short-lived lock taken while a booking is checked and saved, so two people cannot
  // book the same dates at once (works without replica-set transactions). Never sent to clients.
  bookingLockUntil: { type: Date, select: false },
  bookingLockToken: { type: String, select: false },
}, { timestamps: true });

// Indexes for the fleet filters and sorts used by GET /api/cars
carSchema.index({ status: 1, createdAt: -1 });
carSchema.index({ maintenanceTo: 1, maintenanceFrom: 1 });
carSchema.index({ type: 1, dailyRate: 1 });
carSchema.index({ dailyRate: 1 });
carSchema.index({ averageRating: -1 });

module.exports = mongoose.model('Car', carSchema);
