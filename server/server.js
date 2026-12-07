/**
 * ============================================================================
 * DRIVEAWAY BACKEND SERVER
 * ============================================================================
 * Express.js API server for Driveaway Car Rentals (Ahmedabad, Gujarat).
 * Provides RESTful endpoints for authentication, cars fleet, reservations,
 * reviews, Razorpay test-mode payments, image uploads, and discount broadcasting.
 */

const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const { disconnectDB } = require('./config/db');
const { sanitizeInput, isAllowedOrigin, clientUrl } = require('./middleware/securityMiddleware');
const { isDbUnavailable, DB_DOWN_MESSAGE } = require('./utils/handleError');

// Load environment variables (.env)
dotenv.config();

// Refuse to start without a strong JWT secret — a missing/weak secret lets anyone forge admin tokens
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('❌ JWT_SECRET is missing or too short (min 32 chars). Set it in server/.env');
  process.exit(1);
}

const app = express();
const isProd = process.env.NODE_ENV === 'production';

// Without CLIENT_URL, links in emails fall back to a guess; say so loudly instead of failing silently
if (isProd && !process.env.CLIENT_URL) {
  console.warn(`⚠️ CLIENT_URL is not set. Links in emails will point to ${clientUrl()}. Set it to your website's URL.`);
}

app.disable('x-powered-by');
app.set('trust proxy', 1); // correct client IPs behind Render/Vercel proxies (used by rate limiter)

// Secure HTTP headers; allow images in /uploads to be embedded by the frontend origin
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

// Gzip responses — big win for JSON lists of cars/bookings
app.use(compression());

// Enable CORS only for this project's own website(s): exact CLIENT_URL entries, the project's
// production Vercel URL, its preview URLs when VERCEL_PREVIEW_SUFFIX is set, and localhost
// (see securityMiddleware.js)
app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      if (isAllowedOrigin(origin)) return callback(null, true);
      return callback(new Error(`Origin ${origin} not allowed by CORS`));
    },
    // Sign-in uses a bearer token in a header, never cookies, so cross-site credentials stay off
    credentials: false,
  })
);

// Health check for Render and the website's "waking up" banner: 200 only when MongoDB is connected.
// Mounted before the rate limiters so frequent pings never count against anyone.
app.get('/api/health', (req, res) => {
  const dbUp = mongoose.connection.readyState === 1;
  res.set('Cache-Control', 'no-store');
  res.status(dbUp ? 200 : 503).json(dbUp ? { status: 'ok', db: 'up' } : { status: 'degraded', db: 'down' });
});

// Rate limiting: generous global limit + strict limits on auth, password reset, code guessing and public forms
const limiter = (windowMin, max, message) =>
  rateLimit({ windowMs: windowMin * 60 * 1000, max, standardHeaders: true, legacyHeaders: false, message: { message } });

// Uploaded car photos stored in MongoDB. Browsers cache them forever (and revalidate with the ETag),
// so they get their own generous limit instead of counting against the API limiter: a page full of
// photos never trips it, but nobody can pull megabytes out of the database in a loop.
app.get('/api/uploads/:id', limiter(15, 300, 'Too many image requests. Please try again later.'), require('./routes/uploadRoutes').serveUpload);

// Body parsers for JSON payloads and form-encoded data
app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: true, limit: '200kb' }));

// Strip MongoDB operators ($ne, $gt, ...) from all user input
app.use(sanitizeInput);

// Every API route
app.use('/api', limiter(15, 1000, 'Too many requests, please slow down.'));
// Only the exact paths: app.use also matches sub-paths, and /register/verify and /register/resend
// have their own limit below
const authLimiter = limiter(15, 20, 'Too many attempts. Please try again in 15 minutes.');
app.use(['/api/auth/login', '/api/auth/register', '/api/auth/password', '/api/auth/google'], (req, res, next) => (req.path === '/' ? authLimiter(req, res, next) : next()));
// New accounts per IP: each account can hold unpaid bookings, so making many of them quickly is refused
app.post('/api/auth/register', limiter(60, 10, 'Too many new accounts from this network. Please try again in an hour.'));
// Sign-up code checks and new-code requests share one count per IP. Each pending sign-up also allows
// only 5 wrong codes and one email a minute (authController.js).
app.post(['/api/auth/register/verify', '/api/auth/register/resend'], limiter(15, 20, 'Too many code attempts. Please try again in 15 minutes.'));
// Failed sign-ins per account: 10 from any one IP, and 100 in total across all IPs. The per-IP
// bucket stops one attacker quickly without letting a stranger on another IP lock the real owner
// out; the much wider cap still slows a guess spread across many machines.
// Both count the account itself, not the text typed, so its email and username share one count.
const User = require('./models/User');
const loginIdentifier = (req) => String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254);
const resolveLoginAccount = async (req, res, next) => {
  const identifier = loginIdentifier(req);
  req.loginAccount = `id:${identifier}`; // unknown accounts are still limited, by what was typed
  if (identifier) {
    try {
      const user = await User.findOne({ $or: [{ email: identifier }, { username: identifier }] }).select('_id').lean();
      if (user) req.loginAccount = `user:${user._id}`;
    } catch {
      // The login itself reports the database problem; the typed text is a fine key meanwhile
    }
  }
  next();
};
const loginAccount = (req) => req.loginAccount;
const failedLoginLimiter = (max, keyGenerator) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator,
  message: { message: 'Too many failed sign-ins for this account. Please try again in 15 minutes.' },
});
app.post('/api/auth/login',
  resolveLoginAccount,
  failedLoginLimiter(10, (req) => `login:${req.ip}:${loginAccount(req)}`),
  failedLoginLimiter(100, (req) => `login-any:${loginAccount(req)}`));
// Reset emails and reset-token guesses
app.post(['/api/auth/forgot-password', '/api/auth/reset-password/:token'], limiter(15, 8, 'Too many password reset attempts. Please try again in 15 minutes.'));
// Discount-code guessing: checking a code and booking with one share the same count,
// so booking is not a faster way to try codes
const discountLimiter = limiter(15, 30, 'Too many discount code attempts. Please try again in 15 minutes.');
app.post('/api/discount/validate', discountLimiter);
app.post('/api/bookings', (req, res, next) => (req.body && req.body.discountCode ? discountLimiter(req, res, next) : next()));
// Public forms that send email or store submissions
app.post(['/api/contact', '/api/discount/subscribe', '/api/cars/:id/notify'], limiter(15, 10, 'Too many submissions. Please try again later.'));

// Serve older car pictures uploaded to disk before uploads moved to MongoDB
// (cached for a week, no directory listing)
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  maxAge: '7d',
  index: false,
  setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
}));

// ----------------------------------------------------------------------------
// API Route Mounts
// ----------------------------------------------------------------------------
app.use('/api/auth', require('./routes/authRoutes'));          // User & admin authentication (JWT)
app.use('/api/cars', require('./routes/carRoutes'));          // Fleet catalog, CRUD & availability alerts
app.use('/api/bookings', require('./routes/bookingRoutes'));  // Reservations, invoices & cancellations
app.use('/api/reviews', require('./routes/reviewRoutes'));    // Customer ratings and reviews
app.use('/api/contact', require('./routes/contactRoutes'));    // Contact inquiries (team notification)
app.use('/api/admin', require('./routes/adminRoutes'));        // Administrative analytics and management
app.use('/api/discount', require('./routes/discountRoutes'));  // Promo codes, validation & broadcast alerts
app.use('/api/upload', require('./routes/uploadRoutes'));      // Admin car image uploads (stored in MongoDB)
app.use('/api/payments', require('./routes/paymentRoutes'));   // Which checkout the site uses (Razorpay or test)

// Simple liveness response (the database-aware check is /api/health)
app.get('/', (req, res) => res.json({ message: 'Driveaway API Running 🚗' }));

// 404 for unknown API routes
app.use('/api', (req, res) => res.status(404).json({ message: 'Route not found' }));

// Global Error Handler Middleware
// Express recognises an error handler by its four arguments, so `next` stays even though it is unused
app.use((err, req, res, next) => {
  if (err.name === 'CastError') return res.status(400).json({ message: 'Invalid ID format' });
  if (err.name === 'ValidationError') return res.status(400).json({ message: err.message });
  if (err.type === 'entity.too.large') return res.status(413).json({ message: 'Request body too large' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Malformed JSON body' });
  if (err.message && err.message.includes('not allowed by CORS')) return res.status(403).json({ message: err.message });
  if (isDbUnavailable(err)) return res.status(503).json({ message: DB_DOWN_MESSAGE });
  console.error('Unhandled Server Error:', err.stack);
  res.status(500).json({ message: isProd ? 'Internal Server Error' : err.message });
});

const { createTransporter } = require('./utils/emailService');
const { razorpayStatus } = require('./utils/razorpay');
const { sweepPendingAlerts } = require('./utils/carAlertService');
const { expireUnpaidNoShows } = require('./utils/bookingLifecycle');

const PORT = process.env.PORT || 5000;

// Report how email will be sent (Render's free plan blocks SMTP, so use Brevo there)
const reportEmailMode = () => {
  const transporter = createTransporter();
  if (transporter?.mode === 'brevo') {
    console.log('✉️ Email service ready (Brevo API)');
  } else if (transporter) {
    if (process.env.RENDER) console.warn('⚠️ Gmail SMTP is blocked on Render\'s free plan. Set BREVO_API_KEY instead.');
    transporter.verify((err) => {
      if (err) console.error('⚠️ Email service SMTP connection failed:', err.message);
      else console.log('✉️ Email service ready (Gmail SMTP)');
    });
  }
};

// Connect to MongoDB first, then accept traffic (connectDB exits if the first connect fails)
const start = async () => {
  await connectDB();

  const server = app.listen(PORT, () => {
    console.log(`🚗 Driveaway server running on port ${PORT}`);
    reportEmailMode();
    console.log(razorpayStatus());
  });

  // Hourly, and once shortly after startup (a free Render instance sleeps when idle, which resets
  // the timer, so it may never reach a full hour awake):
  //  - email customers waiting for a car whose maintenance window has ended by itself
  //  - cancel pay-at-pickup bookings nobody paid for or collected, so their cars are free again
  // The startup run waits a few seconds so it does not compete with the request that woke the
  // server, and is skipped in tests so they control their own data.
  const SWEEP_MS = 60 * 60 * 1000;
  const STARTUP_SWEEP_DELAY_MS = 5000;
  const sweep = () => {
    expireUnpaidNoShows().catch((err) => console.error('Unpaid booking sweep failed:', err.message));
    sweepPendingAlerts().catch((err) => console.error('Alert sweep failed:', err.message));
  };
  setInterval(sweep, SWEEP_MS).unref();
  if (process.env.NODE_ENV !== 'test') setTimeout(sweep, STARTUP_SWEEP_DELAY_MS).unref();

  // Graceful shutdown on deploys/restarts: stop taking new requests, let in-flight ones finish,
  // then close the database connection. Forced exit after 10 s so a stuck request can't block it.
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down...`);
    setTimeout(() => process.exit(1), 10000).unref();
    server.close(async () => {
      try {
        await disconnectDB();
      } finally {
        process.exit(0);
      }
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

start();
