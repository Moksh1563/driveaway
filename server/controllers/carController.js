const handleError = require('../utils/handleError');
const Car = require('../models/Car');
const Review = require('../models/Review');
const Booking = require('../models/Booking');
const CarAlert = require('../models/CarAlert');
const Upload = require('../models/Upload');
const { triggerCarAvailabilityAlerts } = require('../utils/carAlertService');
const { escapeRegex, isValidEmail } = require('../middleware/securityMiddleware');
const {
  ACTIVE_BOOKING_STATUSES, busyNowMap, withAvailability, bookedRangesFor, decorateCar,
  maintenanceBlockFilter, inMaintenanceOn, carsTakenBetween, countClashes, lockCar,
} = require('../utils/carAvailability');
const { DAY_MS, parseDay, todayStart, addDays, MAX_DURATION_DAYS } = require('../utils/dates');

// Fields an admin may set on a car (prevents overwriting ratings/review counts via the API)
const CAR_FIELDS = ['name', 'company', 'type', 'yearModel', 'dailyRate', 'status', 'maintenanceFrom', 'maintenanceTo',
  'fuelType', 'transmission',
  'seats', 'luggage', 'mileage', 'kilometersDriven', 'description', 'images', 'imageCredits'];
const pickCarFields = (body) => CAR_FIELDS.reduce((acc, k) => {
  if (body[k] !== undefined) acc[k] = body[k];
  return acc;
}, {});
// What an admin can set. Whether a car is out on a trip comes from its bookings.
const CAR_STATUSES = ['Available', 'Maintenance'];
const EFFECTIVE_STATUSES = ['Available', 'Rented', 'Maintenance'];

// Photo and credit links must be web addresses or site paths (/uploads/..., /api/uploads/...),
// never javascript:, data: or other schemes that would run when rendered as a link or image
const isSafeLink = (v) => v === undefined || v === null || v === '' ||
  (typeof v === 'string' && (/^https?:\/\//i.test(v.trim()) || /^\/(?!\/)/.test(v.trim())));

const linkInputError = (fields) => {
  if (fields.images !== undefined) {
    if (!fields.images || typeof fields.images !== 'object' || Array.isArray(fields.images)) return 'Images must be an object of photo links';
    if (!Object.values(fields.images).every(isSafeLink)) return 'Photo links must start with https:// (or be an uploaded photo)';
  }
  if (fields.imageCredits !== undefined) {
    if (!Array.isArray(fields.imageCredits)) return 'Photo credits must be a list';
    const bad = fields.imageCredits.some((c) => !c || typeof c !== 'object' || !isSafeLink(c.url) || !isSafeLink(c.source));
    if (bad) return 'Photo credit links must start with https://';
  }
  return null;
};

/** Check admin input before it reaches the database. Returns an error message or null. */
const carInputError = (fields, { creating }) => {
  const linkError = linkInputError(fields);
  if (linkError) return linkError;
  if (creating || 'dailyRate' in fields) {
    const rate = Number(fields.dailyRate);
    if (fields.dailyRate === null || fields.dailyRate === '' || !Number.isFinite(rate) || rate < 1) {
      return 'Daily rate must be a number of at least ₹1';
    }
  }
  if ('status' in fields && !CAR_STATUSES.includes(fields.status)) {
    return fields.status === 'Rented'
      ? 'Rented is worked out from bookings. Set the car to Available or Maintenance.'
      : `Status must be one of: ${CAR_STATUSES.join(', ')}`;
  }
  return null;
};

const MAX_MAINTENANCE_DAYS = 365;
const isBlank = (v) => v === undefined || v === null || v === '';

/**
 * Read the maintenance window from admin input. Both dates or neither (blank clears the window).
 * @returns {{error: string}|{window: {maintenanceFrom: Date|null, maintenanceTo: Date|null}}|null}
 *   null when the request does not touch the window
 */
const readMaintenanceWindow = (body) => {
  if (!('maintenanceFrom' in body) && !('maintenanceTo' in body)) return null;
  const { maintenanceFrom, maintenanceTo } = body;
  if (isBlank(maintenanceFrom) && isBlank(maintenanceTo)) {
    return { window: { maintenanceFrom: null, maintenanceTo: null } };
  }
  if (isBlank(maintenanceFrom) || isBlank(maintenanceTo)) {
    return { error: 'Give both a maintenance start date and an end date (or clear both)' };
  }
  const from = parseDay(maintenanceFrom);
  const to = parseDay(maintenanceTo);
  if (!from || !to) return { error: 'Maintenance dates must be real dates (YYYY-MM-DD)' };
  if (to < from) return { error: 'Maintenance must end on or after the day it starts' };
  if (to < todayStart()) return { error: 'That maintenance window is already over' };
  if (to - from > MAX_MAINTENANCE_DAYS * DAY_MS) {
    return { error: `A maintenance window can be at most ${MAX_MAINTENANCE_DAYS} days` };
  }
  return { window: { maintenanceFrom: from, maintenanceTo: to } };
};

/**
 * Turn admin input into the fields to save. A set window replaces the old on/off switch
 * (status goes back to Available and the dates decide); switching to Available clears it.
 * @returns {{error: string}|{fields: object}}
 */
const withMaintenance = (fields, body) => {
  const read = readMaintenanceWindow(body);
  const { maintenanceFrom, maintenanceTo, ...rest } = fields;
  if (!read) {
    // The plain switch (Available / Maintenance until further notice) replaces any dated window
    return rest.status ? { fields: { ...rest, maintenanceFrom: null, maintenanceTo: null } } : { fields: rest };
  }
  if (read.error) return read;
  const status = read.window.maintenanceFrom ? 'Available' : rest.status;
  return { fields: { ...rest, ...read.window, ...(status ? { status } : {}) } };
};

/** A maintenance window may not cover days customers already hold. Returns an error message or null. */
const maintenanceBookingError = async (carId, fields) => {
  if (!fields.maintenanceFrom) return null;
  const clashes = await countClashes(carId, fields.maintenanceFrom, addDays(fields.maintenanceTo, 1));
  if (!clashes) return null;
  const what = clashes === 1 ? '1 active booking falls' : `${clashes} active bookings fall`;
  return `${what} in those dates. Move or cancel them first, or pick other maintenance dates.`;
};

/** Trip dates from the fleet filter (?from=&to=): {pickup, ret}, {error}, or null when none given. */
const readTrip = (query) => {
  if (isBlank(query.from) && isBlank(query.to)) return null;
  const pickup = parseDay(query.from);
  const ret = parseDay(query.to);
  if (!pickup || !ret) return { error: 'Pickup and return must both be real dates (YYYY-MM-DD)' };
  if (ret <= pickup) return { error: 'Return must be after pickup' };
  if (ret - pickup > MAX_DURATION_DAYS * DAY_MS) return { error: `A trip can be at most ${MAX_DURATION_DAYS} days` };
  return { pickup, ret };
};

// Photos uploaded to this API are stored in MongoDB and linked as .../api/uploads/<id>
const IMAGE_KEYS = ['main', 'img1', 'img2', 'img3', 'img4'];
const UPLOAD_ID_RE = /\/api\/uploads\/([a-f0-9]{24})$/i;
const uploadIdsIn = (images) => Object.values(images || {})
  .map((url) => (typeof url === 'string' ? UPLOAD_ID_RE.exec(url.trim()) : null))
  .filter(Boolean)
  .map((m) => m[1].toLowerCase());

/** Delete uploaded photos that no car shows any more, so they don't fill the free 512 MB database. */
const removeUnusedUploads = async (ids) => {
  for (const id of new Set(ids)) {
    const link = new RegExp(`/api/uploads/${id}$`, 'i');
    const inUse = await Car.exists({ $or: IMAGE_KEYS.map((k) => ({ [`images.${k}`]: link })) });
    if (!inUse) await Upload.deleteOne({ _id: id });
  }
};

// Car data changes when admins edit it and when customers book, so browsers must check back each time
// (the ETag makes that a cheap 304 when nothing changed)
const revalidate = (res) => {
  res.set('Cache-Control', 'no-cache');
  res.vary('Authorization');
};

// Fields the public list never shows (they are on GET /api/cars/:id): photo credits, the gallery
// photos and the description are most of the payload. Admins get everything, because the admin
// editor fills its form from this list and saving blanks would wipe the stored values.
const LIST_HIDDEN = '-imageCredits -description -__v -images.img1 -images.img2 -images.img3 -images.img4';

// @desc   Get all cars with filters/pagination
// @route  GET /api/cars
exports.getCars = async (req, res) => {
  try {
    const { type, fuelType, transmission, minPrice, maxPrice, status, search, sort } = req.query;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 12));
    const trip = readTrip(req.query);
    if (trip && trip.error) return res.status(400).json({ message: trip.error });
    const query = {};
    const and = [];

    if (type) query.type = type;
    if (fuelType) query.fuelType = fuelType;
    if (transmission) query.transmission = transmission;
    // status filters on today's effective status (Maintenance / out on a booking today / Available)
    if (status && EFFECTIVE_STATUSES.includes(status)) {
      const today = todayStart();
      const inMaintenance = maintenanceBlockFilter(today, addDays(today, 1));
      if (status === 'Maintenance') {
        and.push(inMaintenance);
      } else {
        const busyIds = [...(await busyNowMap()).keys()];
        and.push({ $nor: [inMaintenance] });
        and.push({ _id: status === 'Rented' ? { $in: busyIds } : { $nin: busyIds } });
      }
    }
    // Trip dates: only cars nobody holds and that are not in maintenance on any of those days
    if (trip) {
      const taken = await carsTakenBetween(trip.pickup, trip.ret);
      and.push({ _id: { $nin: taken } });
      and.push({ $nor: [maintenanceBlockFilter(trip.pickup, trip.ret)] });
    }
    if (minPrice || maxPrice) {
      query.dailyRate = {};
      if (minPrice && !isNaN(minPrice)) query.dailyRate.$gte = Number(minPrice);
      if (maxPrice && !isNaN(maxPrice)) query.dailyRate.$lte = Number(maxPrice);
      if (!Object.keys(query.dailyRate).length) delete query.dailyRate;
    }
    if (search) {
      const rx = escapeRegex(search);
      and.push({ $or: [
        { name: { $regex: rx, $options: 'i' } },
        { company: { $regex: rx, $options: 'i' } },
        { type: { $regex: rx, $options: 'i' } },
      ] });
    }
    if (and.length) query.$and = and;

    let sortObj = { createdAt: -1 };
    if (sort === 'price_asc') sortObj = { dailyRate: 1 };
    else if (sort === 'price_desc') sortObj = { dailyRate: -1 };
    else if (sort === 'newest') sortObj = { createdAt: -1 };
    else if (sort === 'rating') sortObj = { averageRating: -1 };

    const skip = (page - 1) * limit;
    const [cars, totalCars] = await Promise.all([
      Car.find(query).select(req.user?.role === 'admin' ? '-__v' : LIST_HIDDEN).sort({ ...sortObj, _id: 1 }).skip(skip).limit(limit).lean(),
      Car.countDocuments(query),
    ]);

    revalidate(res);
    res.json({
      cars: await withAvailability(cars),
      totalPages: Math.ceil(totalCars / limit),
      currentPage: page,
      totalCars,
    });
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Get single car with reviews and the dates it is already booked
// @route  GET /api/cars/:id
exports.getCarById = async (req, res) => {
  try {
    const [car, reviews] = await Promise.all([
      Car.findById(req.params.id).lean(),
      Review.find({ car: req.params.id }).populate('user', 'name').sort({ createdAt: -1 }).limit(50).lean(),
    ]);
    if (!car) return res.status(404).json({ message: 'Car not found' });
    const [busy, bookedRanges] = await Promise.all([busyNowMap([car._id]), bookedRangesFor(car._id)]);
    revalidate(res);
    res.json({ car: { ...decorateCar(car, busy), bookedRanges }, reviews });
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Create car (Admin)
// @route  POST /api/cars
exports.createCar = async (req, res) => {
  try {
    const picked = pickCarFields(req.body);
    const invalid = carInputError(picked, { creating: true });
    if (invalid) return res.status(400).json({ message: invalid });
    const prepared = withMaintenance(picked, req.body);
    if (prepared.error) return res.status(400).json({ message: prepared.error });
    const car = await Car.create(prepared.fields);
    const [decorated] = await withAvailability([car.toObject()]);
    res.status(201).json(decorated);
  } catch (error) {
    handleError(res, error);
  }
};

/**
 * After an admin change: tell waiting customers if the car is no longer in maintenance today.
 * The alert service sends only if no booking covers today.
 */
const alertIfReleased = (before, after) => {
  if (before && inMaintenanceOn(before) && !inMaintenanceOn(after)) {
    triggerCarAvailabilityAlerts(after._id).catch(err => console.error(err));
  }
};

// @desc   Update car (Admin)
// @route  PUT /api/cars/:id
exports.updateCar = async (req, res) => {
  try {
    const picked = pickCarFields(req.body);
    const invalid = carInputError(picked, { creating: false });
    if (invalid) return res.status(400).json({ message: invalid });
    const prepared = withMaintenance(picked, req.body);
    if (prepared.error) return res.status(400).json({ message: prepared.error });
    const { fields } = prepared;
    const before = await Car.findById(req.params.id).select('status maintenanceFrom maintenanceTo images').lean();
    if (!before) return res.status(404).json({ message: 'Car not found' });
    // A new maintenance window is checked against bookings and saved under the car lock that
    // createBooking also takes, so a booking cannot slip into the window between the two
    const release = fields.maintenanceFrom ? await lockCar(before._id) : null;
    if (fields.maintenanceFrom && !release) {
      return res.status(409).json({ message: 'Someone is booking this car right now. Please try again in a moment.' });
    }
    let car;
    try {
      const clash = await maintenanceBookingError(before._id, fields);
      if (clash) return res.status(409).json({ message: clash });
      car = await Car.findByIdAndUpdate(req.params.id, fields, { new: true, runValidators: true }).lean();
    } finally {
      if (release) await release();
    }
    if (!car) return res.status(404).json({ message: 'Car not found' });

    alertIfReleased(before, car);
    if (fields.images !== undefined) {
      const kept = new Set(uploadIdsIn(car.images));
      removeUnusedUploads(uploadIdsIn(before.images).filter((id) => !kept.has(id)))
        .catch((err) => console.error('Could not remove replaced photos:', err.message));
    }

    const [decorated] = await withAvailability([car]);
    res.json(decorated);
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Delete car (Admin)
// @route  DELETE /api/cars/:id
exports.deleteCar = async (req, res) => {
  try {
    const activeBookings = await Booking.findOne({
      car: req.params.id,
      status: { $in: ACTIVE_BOOKING_STATUSES },
    });
    if (activeBookings) return res.status(400).json({ message: 'Cannot delete car with active bookings' });
    const deleted = await Car.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'Car not found' });
    await CarAlert.deleteMany({ car: deleted._id });
    removeUnusedUploads(uploadIdsIn(deleted.images)).catch((err) => console.error('Could not remove the deleted car photos:', err.message));
    res.json({ message: 'Car removed successfully' });
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Change car status (Admin): Available or Maintenance
// @route  PATCH /api/cars/:id/status
exports.changeCarStatus = async (req, res) => {
  try {
    const invalid = carInputError({ status: req.body.status }, { creating: false });
    if (invalid) return res.status(400).json({ message: invalid });
    const before = await Car.findById(req.params.id).select('status maintenanceFrom maintenanceTo').lean();
    if (!before) return res.status(404).json({ message: 'Car not found' });
    // 'Available' also ends any maintenance window; 'Maintenance' means off the road until further notice
    const car = await Car.findByIdAndUpdate(
      req.params.id,
      { status: req.body.status, maintenanceFrom: null, maintenanceTo: null },
      { new: true }
    ).lean();
    if (!car) return res.status(404).json({ message: 'Car not found' });

    // If the car came out of maintenance, notify subscribed users
    alertIfReleased(before, car);

    const [decorated] = await withAvailability([car]);
    res.json(decorated);
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Subscribe for car availability alert
// @route  POST /api/cars/:id/notify
exports.subscribeCarAlert = async (req, res) => {
  try {
    const { email } = req.body;
    if (!isValidEmail(email)) {
      return res.status(400).json({ message: 'A valid email address is required' });
    }

    const found = await Car.findById(req.params.id).lean();
    if (!found) {
      return res.status(404).json({ message: 'Car not found' });
    }

    // Offered only while the car is in maintenance or out on a booking today
    const [car] = await withAvailability([found]);
    if (car.status === 'Available') {
      return res.status(400).json({ message: 'This car is already available for booking!' });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check if user already subscribed and pending notification
    const existing = await CarAlert.findOne({
      car: car._id,
      email: normalizedEmail,
      notified: false,
    });

    if (existing) {
      return res.json({ message: `You are already registered to receive an alert at ${normalizedEmail} when this ${car.name} becomes available!` });
    }

    const alert = await CarAlert.create({
      car: car._id,
      email: normalizedEmail,
      user: req.user ? req.user._id : null,
      notified: false,
    });

    res.status(201).json({
      message: `You're all set! We'll email ${normalizedEmail} the moment this ${car.name} is back and ready to book.`,
      alert: { _id: alert._id, car: alert.car, email: alert.email },
    });
  } catch (error) {
    handleError(res, error);
  }
};
