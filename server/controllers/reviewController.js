const handleError = require('../utils/handleError');
const Review = require('../models/Review');
const Booking = require('../models/Booking');
const { recomputeCarRating } = require('../utils/ratings');

// Public responses show the reviewer's display name only, never their login username

// @desc   Create review
// @route  POST /api/reviews
exports.createReview = async (req, res) => {
  try {
    const { bookingId, rating, reviewText } = req.body;
    const numRating = Number(rating);
    if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
      return res.status(400).json({ message: 'Rating must be a whole number from 1 to 5' });
    }
    if (reviewText !== undefined && (typeof reviewText !== 'string' || reviewText.length > 1000)) {
      return res.status(400).json({ message: 'Review text must be under 1000 characters' });
    }

    const booking = await Booking.findById(bookingId);
    if (!booking) return res.status(404).json({ message: 'Booking not found' });
    if (booking.user.toString() !== req.user.id) return res.status(403).json({ message: 'Not authorized' });
    if (booking.status !== 'Completed') return res.status(400).json({ message: 'You can only review completed bookings' });

    // Includes the user so the lookup uses the unique { user, booking } index instead of scanning
    // every review (the booking's owner was checked above, so the answer is the same)
    const existingReview = await Review.findOne({ user: req.user.id, booking: bookingId });
    if (existingReview) return res.status(400).json({ message: 'You have already reviewed this booking' });

    const review = await Review.create({
      user: req.user.id,
      car: booking.car,
      booking: bookingId,
      rating: numRating,
      reviewText: (reviewText || '').trim(),
    });

    await recomputeCarRating(booking.car);

    const populated = await Review.findById(review._id).populate('user', 'name');
    res.status(201).json(populated);
  } catch (error) {
    if (error.code === 11000) return res.status(400).json({ message: 'You have already reviewed this booking' });
    handleError(res, error);
  }
};

// @desc   Get reviews for a car
// @route  GET /api/reviews/car/:carId
exports.getCarReviews = async (req, res) => {
  try {
    const reviews = await Review.find({ car: req.params.carId })
      .populate('user', 'name')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    res.json(reviews);
  } catch (error) {
    handleError(res, error);
  }
};
