/**
 * Car availability is decided by bookings and maintenance dates, not by a flag on the car.
 *  - Maintenance: the admin sets a window maintenanceFrom..maintenanceTo (India calendar days, both
 *    included). A stored status 'Maintenance' without dates (older data) means off the road until
 *    further notice. An old stored 'Rented' counts as 'Available'.
 *  - A car is out right now when a Pending/Confirmed booking covers today (India date).
 *  - Two bookings clash when existing.pickup < new.return AND existing.return > new.pickup (half-open days).
 *  - A trip [pickup, return) clashes with a maintenance window when from < return AND to >= pickup.
 */
const crypto = require('crypto');
const Booking = require('../models/Booking');
const Car = require('../models/Car');
const User = require('../models/User');
const { todayStart, addDays } = require('./dates');

const ACTIVE_BOOKING_STATUSES = ['Pending', 'Confirmed'];

const dayISO = (date) => new Date(date).toISOString().slice(0, 10);

/**
 * The car's maintenance that is not over yet (by the given day), or null.
 * @returns {{from: Date|null, to: Date|null, open: boolean}|null} open = no end date (older data)
 */
const maintenanceOf = (car, from = todayStart()) => {
  if (!car) return null;
  if (car.maintenanceFrom && car.maintenanceTo) {
    const window = { from: new Date(car.maintenanceFrom), to: new Date(car.maintenanceTo), open: false };
    return window.to >= from ? window : null;
  }
  return car.status === 'Maintenance' ? { from: null, to: null, open: true } : null;
};

/** Does maintenance m block a trip [pickup, ret)? */
const maintenanceBlocks = (m, pickup, ret) => Boolean(m) && (m.open || (m.from < ret && m.to >= pickup));

/** Maintenance that stops the car being used on the trip [pickup, ret), or null. */
const maintenanceClash = (car, pickup, ret) => {
  const m = maintenanceOf(car, pickup);
  return maintenanceBlocks(m, pickup, ret) ? m : null;
};

const inMaintenanceOn = (car, day = todayStart()) => Boolean(maintenanceClash(car, day, addDays(day, 1)));

/** Mongo filter for cars whose maintenance blocks the trip [pickup, ret). */
const maintenanceBlockFilter = (pickup, ret) => ({
  $or: [
    { status: 'Maintenance', maintenanceTo: null },
    { maintenanceFrom: { $lt: ret }, maintenanceTo: { $gte: pickup } },
  ],
});

/** What clients see: {from, to} as "YYYY-MM-DD", or open for no end date; null when none is coming. */
const maintenanceView = (car) => {
  const m = maintenanceOf(car);
  if (!m) return null;
  return m.open ? { from: null, to: null, open: true } : { from: dayISO(m.from), to: dayISO(m.to), open: false };
};

/** "5 Dec 2026" style label for a maintenance message. */
const dayLabel = (date) => new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Customer-facing sentence for maintenance m. */
const maintenanceMessage = (m) => (m.open
  ? 'This car is in maintenance until further notice.'
  : `This car is in maintenance from ${dayLabel(m.from)} to ${dayLabel(m.to)}.`);

const adminStatusOf = (car) => (inMaintenanceOn(car) ? 'Maintenance' : 'Available');

/** Filter for active bookings on a car (or cars) that cover the given day. */
const coveringFilter = (day) => ({
  status: { $in: ACTIVE_BOOKING_STATUSES },
  pickupDate: { $lte: day },
  returnDate: { $gt: day },
});

/**
 * For the given cars (or every car), which are out today and when they are next free.
 * Back-to-back bookings are followed, so nextFreeDate is the first day nobody holds the car.
 * @returns {Promise<Map<string, Date>>} carId -> next free day, only for cars that are out today
 */
const busyNowMap = async (carIds) => {
  const today = todayStart();
  const filter = coveringFilter(today);
  if (carIds) filter.car = { $in: carIds };
  const busyIds = await Booking.distinct('car', filter);
  const map = new Map();
  if (!busyIds.length) return map;

  const upcoming = await Booking.find({
    car: { $in: busyIds },
    status: { $in: ACTIVE_BOOKING_STATUSES },
    returnDate: { $gt: today },
  }).select('car pickupDate returnDate').sort({ pickupDate: 1 }).lean();

  const byCar = new Map();
  for (const b of upcoming) {
    const id = b.car.toString();
    if (!byCar.has(id)) byCar.set(id, []);
    byCar.get(id).push(b);
  }
  for (const id of busyIds.map(String)) {
    let freeFrom = today;
    for (const b of byCar.get(id) || []) {
      if (b.pickupDate <= freeFrom && b.returnDate > freeFrom) freeFrom = b.returnDate;
    }
    map.set(id, freeFrom);
  }
  return map;
};

/** Add bookedNow, nextFreeDate, maintenance, adminStatus and today's effective status to plain car objects. */
const decorateCar = (car, busy) => {
  const freeFrom = busy.get(car._id.toString());
  const adminStatus = adminStatusOf(car);
  const bookedNow = Boolean(freeFrom);
  return {
    ...car,
    adminStatus,
    bookedNow,
    maintenance: maintenanceView(car),
    nextFreeDate: bookedNow ? freeFrom.toISOString() : null,
    status: adminStatus === 'Maintenance' ? 'Maintenance' : bookedNow ? 'Rented' : 'Available',
  };
};

const withAvailability = async (cars) => {
  if (!cars.length) return [];
  const busy = await busyNowMap(cars.map((c) => c._id));
  return cars.map((car) => decorateCar(car, busy));
};

/** Is the car free for someone to book or be told about right now? */
const isAvailableNow = async (car) => {
  if (!car || inMaintenanceOn(car)) return false;
  const covering = await Booking.exists({ car: car._id, ...coveringFilter(todayStart()) });
  return !covering;
};

/** Upcoming booked ranges for a car's calendar (no customer data). */
const bookedRangesFor = async (carId) => {
  const ranges = await Booking.find({
    car: carId,
    status: { $in: ACTIVE_BOOKING_STATUSES },
    returnDate: { $gt: todayStart() },
  }).select('pickupDate returnDate -_id').sort({ pickupDate: 1 }).limit(200).lean();
  return ranges.map((r) => ({ pickupDate: r.pickupDate.toISOString(), returnDate: r.returnDate.toISOString() }));
};

/** Ids of cars with an active booking that overlaps [pickup, ret). */
const carsTakenBetween = (pickup, ret) => Booking.distinct('car', {
  status: { $in: ACTIVE_BOOKING_STATUSES },
  pickupDate: { $lt: ret },
  returnDate: { $gt: pickup },
});

/** How many active bookings on a car overlap [pickup, ret). */
const countClashes = (carId, pickup, ret) => Booking.countDocuments({
  car: carId,
  status: { $in: ACTIVE_BOOKING_STATUSES },
  pickupDate: { $lt: ret },
  returnDate: { $gt: pickup },
});

/** An active booking that overlaps [pickup, ret), if any. */
const findClash = (carId, pickup, ret) => Booking.findOne({
  car: carId,
  status: { $in: ACTIVE_BOOKING_STATUSES },
  pickupDate: { $lt: ret },
  returnDate: { $gt: pickup },
}).select('_id pickupDate returnDate').lean();

/**
 * Short-lived lock on one document (its bookingLockUntil/bookingLockToken fields), held while a
 * booking is checked and saved. Works without replica-set transactions. Returns a release function,
 * or null if the lock stayed busy for too long (or the document no longer exists).
 */
const LOCK_MS = 15000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lockDocument = async (Model, id, what, { attempts = 60 } = {}) => {
  const token = crypto.randomBytes(8).toString('hex');
  for (let i = 0; i < attempts; i++) {
    const now = new Date();
    const result = await Model.updateOne(
      { _id: id, $or: [{ bookingLockUntil: null }, { bookingLockUntil: { $lte: now } }] },
      { $set: { bookingLockUntil: new Date(now.getTime() + LOCK_MS), bookingLockToken: token } },
      { timestamps: false }
    );
    if (result.modifiedCount === 1) {
      return () => Model.updateOne(
        { _id: id, bookingLockToken: token },
        { $unset: { bookingLockUntil: '', bookingLockToken: '' } },
        { timestamps: false }
      ).catch((err) => console.error(`Could not release ${what} lock:`, err.message));
    }
    // Nothing to wait for when the document is gone (e.g. a customer account deleted meanwhile).
    // Checked every tenth miss only: a busy lock does not match the filter either.
    if (i % 10 === 0 && !(await Model.exists({ _id: id }))) return null;
    await sleep(40 + Math.floor(Math.random() * 60));
  }
  return null;
};

/** Per-car lock: two people cannot take the same dates at once. */
const lockCar = (carId, opts) => lockDocument(Car, carId, 'car', opts);

/**
 * Per-customer lock: one booking at a time per account, so the unpaid-booking cap and the
 * per-customer discount limits count every booking the customer has (even from two tabs at once).
 * Take it before lockCar, never while holding a car lock.
 */
const lockUser = (userId, opts) => lockDocument(User, userId, 'customer', opts);

module.exports = {
  ACTIVE_BOOKING_STATUSES,
  adminStatusOf,
  maintenanceOf,
  maintenanceClash,
  maintenanceMessage,
  maintenanceBlockFilter,
  inMaintenanceOn,
  carsTakenBetween,
  countClashes,
  busyNowMap,
  decorateCar,
  withAvailability,
  isAvailableNow,
  bookedRangesFor,
  findClash,
  lockCar,
  lockUser,
};
