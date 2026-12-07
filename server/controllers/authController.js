const handleError = require('../utils/handleError');
const User = require('../models/User');
const PendingSignup = require('../models/PendingSignup');
const RevokedToken = require('../models/RevokedToken');
const bcrypt = require('bcryptjs');

// Cost of new password hashes. bcryptjs runs on the main thread, and on the small production
// instance each extra round doubles the CPU a sign-in takes; 10 is OWASP's minimum for bcrypt.
// Older cost-12 hashes still verify (the cost is stored in each hash).
const BCRYPT_COST = 10;
// Compared against when no account matches, so a login takes as long whether or not the account
// exists. Same cost as real hashes. Made on the first sign-in instead of at startup, so it does not
// slow the server waking up.
let dummyHash = null;
const getDummyHash = () => {
  if (!dummyHash) dummyHash = bcrypt.hash('no-such-account', BCRYPT_COST).catch((err) => { dummyHash = null; throw err; });
  return dummyHash;
};
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { isValidEmail, clientUrl } = require('../middleware/securityMiddleware');
const emailService = require('../utils/emailService');
const { isIndianMobile, parseBirthDay, birthdayAt, MIN_AGE } = require('../utils/driverDetails');
const { todayStart } = require('../utils/dates');

const isStr = (v) => typeof v === 'string';
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;
const PASSWORD_MSG = 'Password must be 8 to 128 characters and include at least one letter and one number';

const RESET_TOKEN_MINUTES = 30;
const RESET_RESEND_GAP_MS = 60 * 1000; // at most one reset email per account per minute
const FORGOT_MESSAGE = 'If an account exists for that email, a reset link is on its way.';
// Every forgot-password answer takes at least this long, so the time taken does not show whether the
// account exists (only a real account gets its reset token saved)
const FORGOT_MIN_MS = 300;
// The code lets the reset page offer a new link only when the link itself is the problem
const RESET_INVALID = { code: 'RESET_LINK_INVALID', message: 'This reset link is invalid or has expired. Please request a new one.' };

// Each token gets its own random id (jti), so signing out can end exactly that session
const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '7d',
    algorithm: 'HS256',
    jwtid: crypto.randomUUID(),
  });
};

// Shared with Sign in with Google (googleAuthController.js)
exports.generateToken = generateToken;
exports.BCRYPT_COST = BCRYPT_COST;

const waitUntil = (time) => new Promise((resolve) => setTimeout(resolve, Math.max(0, time - Date.now())));

// Profile driver details. Each may be left blank (cleared); a value that is given must be a real one,
// by the same rules a booking uses (utils/driverDetails.js).
const MAX_AGE = 100;
const MAX_EXPERIENCE_YEARS = 80;
const blank = (v) => v === null || v === '' || (isStr(v) && !v.trim());
const profileDriverError = (body) => {
  for (const [field, label] of [['phone', 'phone number'], ['emergencyPhone', 'emergency contact number']]) {
    if (body[field] !== undefined && !blank(body[field]) && !isIndianMobile(body[field])) {
      return `Enter a 10-digit Indian mobile number for the ${label}`;
    }
  }
  if (body.dateOfBirth !== undefined && !blank(body.dateOfBirth)) {
    const dob = parseBirthDay(body.dateOfBirth);
    const today = todayStart();
    if (!dob || dob > today) return 'Enter a real date of birth';
    if (birthdayAt(dob, MIN_AGE) > today) return `You must be at least ${MIN_AGE} to drive with us`;
    if (birthdayAt(dob, MAX_AGE) <= today) return `Enter a date of birth less than ${MAX_AGE} years ago`;
  }
  if (body.drivingExperience !== undefined && !blank(body.drivingExperience)) {
    const years = Number(body.drivingExperience);
    if (!Number.isInteger(years) || years < 0 || years > MAX_EXPERIENCE_YEARS) {
      return `Driving experience must be a whole number of years from 0 to ${MAX_EXPERIENCE_YEARS}`;
    }
  }
  return null;
};

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

// Sign-up is confirmed with a 6-digit code emailed to the address (POST /register, then /register/verify)
const SIGNUP_CODE_MINUTES = 10;
const SIGNUP_MAX_ATTEMPTS = 5;
const SIGNUP_RESEND_GAP_MS = 60 * 1000; // at most one code email per pending sign-up per minute
const SIGNUP_RESEND_MESSAGE = 'If a sign-up is waiting for that email, a new code is on its way.';
const TAKEN_MESSAGE = 'User with this email or username already exists';
const SIGNUP_PAUSED = 'Sign-up is paused: email is not set up on the server. Please try again later.';
// The code tells the sign-up page to send the visitor back to the form (the pending sign-up is gone)
const signupRestart = (message) => ({ code: 'SIGNUP_RESTART', message });

const newSignupCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
// Keyed with the server secret and a per-record salt, so a leaked database row cannot be checked
// offline against all million codes
const hashSignupCode = (code, salt) =>
  crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${salt}:${code}`).digest('hex');
const freshCode = () => {
  const code = newSignupCode();
  const codeSalt = crypto.randomBytes(16).toString('hex');
  return { code, codeSalt, codeHash: hashSignupCode(code, codeSalt) };
};
// A secret handed only to the browser that started the sign-up. Verify and resend need it, so
// someone who types the same email elsewhere cannot swap in their own password (or username) and
// have the real owner's code create an account the stranger can sign in to.
const newSignupToken = () => crypto.randomBytes(24).toString('hex');
const signupTokenHash = (token) => (isStr(token) && /^[a-f0-9]{48}$/.test(token) ? sha256(token) : null);
const codeMatches = (code, pending) => {
  const given = Buffer.from(hashSignupCode(code, pending.codeSalt), 'hex');
  const stored = Buffer.from(String(pending.codeHash), 'hex');
  return given.length === stored.length && crypto.timingSafeEqual(given, stored);
};

// Email the code. Outside production it is also printed to the server console, so sign-up works on a
// computer with no email set up. Resolves to true when the code reached the visitor one way or the other.
const sendSignupCode = async ({ email, name, code }) => {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) console.log(`🔑 Sign-up code for ${email} (shown outside production only): ${code}`);
  let result;
  try {
    result = await emailService.sendSignupCodeEmail({ to: email, name, code });
  } catch (err) {
    result = { sent: false, error: err.message };
  }
  if (result && result.sent === false && isProd) console.warn(`⚠️ Sign-up code email not sent: ${result.error || 'unknown error'}`);
  return !isProd || Boolean(result && result.sent);
};

// Production cannot confirm anyone's email without a way to send it
const signupEmailReady = () => {
  if (process.env.NODE_ENV !== 'production') return true;
  const status = emailService.emailStatus();
  return Boolean(status.mode && status.sender);
};

// Only an automated test run gets the code in the answer (never development or production)
const withTestCode = (body, code) => (process.env.NODE_ENV === 'test' ? { ...body, devCode: code } : body);

const pendingAnswer = (email, signupToken) => ({ pending: true, email, signupToken, message: `We sent a 6-digit code to ${email}` });
// A pending sign-up that is over for good (expired or out of tries): safe to clear, whoever asks
const deadPending = (email) => ({ email, $or: [{ expiresAt: { $lte: new Date() } }, { attempts: { $gte: SIGNUP_MAX_ATTEMPTS } }] });

// @desc   Start a sign-up: check the details and email a 6-digit code. The account is only created
//         by verifyRegistration, once the code is entered.
// @route  POST /api/auth/register
exports.register = async (req, res) => {
  try {
    const { username, name, email, phone, password } = req.body;
    if (![username, name, email, password].every(isStr) || !username.trim() || !name.trim() || !email.trim() || !password) {
      return res.status(400).json({ message: 'Please provide all required fields' });
    }
    if (!isValidEmail(email)) return res.status(400).json({ message: 'Please enter a valid email address' });
    if (!/^[a-zA-Z0-9_.]{3,30}$/.test(username.trim())) {
      return res.status(400).json({ message: 'Username must be 3-30 characters (letters, numbers, _ or .)' });
    }
    if (name.trim().length > 80) return res.status(400).json({ message: 'Name is too long' });
    if (phone !== undefined && (!isStr(phone) || phone.length > 20)) return res.status(400).json({ message: 'Invalid phone number' });
    if (!PASSWORD_RULE.test(password)) return res.status(400).json({ message: PASSWORD_MSG });
    if (!signupEmailReady()) return res.status(503).json({ message: SIGNUP_PAUSED });

    const normalizedEmail = email.trim().toLowerCase();
    const normalizedUsername = username.trim().toLowerCase();

    const userExists = await User.exists({
      $or: [
        { email: normalizedEmail },
        { username: normalizedUsername }
      ]
    });
    if (userExists) return res.status(400).json({ message: TAKEN_MESSAGE });

    const details = {
      username: normalizedUsername,
      name: name.trim(),
      phone: phone ? phone.trim() : '',
      passwordHash: await bcrypt.hash(password, BCRYPT_COST),
    };
    const now = Date.now();
    const existing = await PendingSignup.findOne({ email: normalizedEmail, expiresAt: { $gt: new Date(now) } }).select('lastSentAt sessionHash').lean();

    if (existing && now - new Date(existing.lastSentAt).getTime() < SIGNUP_RESEND_GAP_MS) {
      // The same browser sent the form again within a minute (say, after fixing the username): keep
      // the code already emailed, and its attempt count, instead of sending another email
      const givenHash = signupTokenHash(req.body.signupToken);
      if (givenHash && givenHash === existing.sessionHash) {
        const kept = await PendingSignup.updateOne({ _id: existing._id, sessionHash: givenHash }, { $set: details });
        if (kept.matchedCount === 1) return res.status(202).json(pendingAnswer(normalizedEmail, req.body.signupToken));
      } else {
        // Anyone else waits out the minute, so the inbox is not flooded and the code just sent is
        // not replaced under the person entering it
        return res.status(429).json({ message: 'A code was sent to this email less than a minute ago. Please wait a minute, then try again.' });
      }
    }

    // A new code and a new browser secret: whoever started an earlier sign-up for this email can no
    // longer finish it
    const { code, codeSalt, codeHash } = freshCode();
    const signupToken = newSignupToken();
    await PendingSignup.findOneAndUpdate(
      { email: normalizedEmail },
      {
        $set: {
          ...details, codeHash, codeSalt, sessionHash: sha256(signupToken), attempts: 0,
          lastSentAt: new Date(now), expiresAt: new Date(now + SIGNUP_CODE_MINUTES * 60 * 1000),
        },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );

    if (!(await sendSignupCode({ email: normalizedEmail, name: details.name, code }))) {
      // Nobody could ever enter this code, so do not keep it (and the next try sends again at once)
      await PendingSignup.deleteOne({ email: normalizedEmail, codeHash });
      return res.status(503).json({ message: 'We could not send the code email right now. Please try again in a few minutes.' });
    }

    res.status(202).json(withTestCode(pendingAnswer(normalizedEmail, signupToken), code));
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Confirm a sign-up with the emailed code and create the account
// @route  POST /api/auth/register/verify
// @access Public (rate limited)
exports.verifyRegistration = async (req, res) => {
  try {
    const { email, code } = req.body;
    if (!isValidEmail(email)) return res.status(400).json({ message: 'Please enter a valid email address' });
    if (!isStr(code) || !/^\d{6}$/.test(code.trim())) return res.status(400).json({ message: 'Enter the 6-digit code from the email' });
    const normalizedEmail = email.trim().toLowerCase();
    const sessionHash = signupTokenHash(req.body.signupToken);

    // Count the attempt before checking it, in one atomic step, so simultaneous guesses cannot get
    // past the limit. Only the browser that started this sign-up can try a code at all.
    const pending = sessionHash && await PendingSignup.findOneAndUpdate(
      { email: normalizedEmail, sessionHash, expiresAt: { $gt: new Date() }, attempts: { $lt: SIGNUP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true }
    ).lean();
    if (!pending) {
      // Expired, used up, never started, or started again elsewhere. Only a sign-up that is over for
      // good is cleared, so a stranger cannot delete someone else's live one.
      await PendingSignup.deleteOne(deadPending(normalizedEmail));
      return res.status(400).json(signupRestart('This sign-up has expired or ended. Please send the form again for a new code.'));
    }

    if (!codeMatches(code.trim(), pending)) {
      const left = SIGNUP_MAX_ATTEMPTS - pending.attempts;
      if (left <= 0) {
        await PendingSignup.deleteOne({ _id: pending._id });
        return res.status(400).json(signupRestart('That code was entered wrong too many times. Please sign up again.'));
      }
      return res.status(400).json({ message: `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` });
    }

    // Take the record, guarded on this exact code, so one code can only ever create one account
    const claimed = await PendingSignup.findOneAndDelete({ _id: pending._id, codeHash: pending.codeHash }).lean();
    if (!claimed) return res.status(400).json(signupRestart('This code has already been used. Please sign up again.'));

    // Someone may have taken the email or username since the code was sent
    if (await User.exists({ $or: [{ email: claimed.email }, { username: claimed.username }] })) {
      return res.status(400).json({ message: TAKEN_MESSAGE });
    }

    let user;
    try {
      user = await User.create({
        username: claimed.username,
        name: claimed.name,
        email: claimed.email,
        phone: claimed.phone || '',
        password: claimed.passwordHash,
      });
    } catch (err) {
      // Lost a race with another sign-up for the same email or username
      if (err && err.code === 11000) return res.status(400).json({ message: TAKEN_MESSAGE });
      throw err;
    }

    const userObj = user.toObject();
    delete userObj.password;

    res.status(201).json({ token: generateToken(user._id), user: userObj });
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Email a new sign-up code. The same answer whether or not a sign-up is waiting.
// @route  POST /api/auth/register/resend
// @access Public (rate limited)
exports.resendRegistrationCode = async (req, res) => {
  const startedAt = Date.now();
  const answer = async () => {
    await waitUntil(startedAt + FORGOT_MIN_MS);
    res.json({ message: SIGNUP_RESEND_MESSAGE });
  };
  try {
    const { email } = req.body;
    const sessionHash = signupTokenHash(req.body.signupToken);
    if (!isValidEmail(email) || !sessionHash) return answer();
    const now = Date.now();
    const { code, codeSalt, codeHash } = freshCode();
    // A new code, a fresh attempt count and a fresh ten minutes, but at most once a minute, and only
    // for the browser that started the sign-up
    const pending = await PendingSignup.findOneAndUpdate(
      {
        email: email.trim().toLowerCase(),
        sessionHash,
        expiresAt: { $gt: new Date(now) },
        lastSentAt: { $lte: new Date(now - SIGNUP_RESEND_GAP_MS) },
      },
      {
        $set: {
          codeHash, codeSalt, attempts: 0,
          lastSentAt: new Date(now), expiresAt: new Date(now + SIGNUP_CODE_MINUTES * 60 * 1000),
        },
      },
      { new: true }
    ).lean();

    // Not awaited: the response time must not show whether a sign-up is waiting
    if (pending) {
      sendSignupCode({ email: pending.email, name: pending.name, code })
        .catch((err) => console.error('❌ Sign-up code email failed:', err.message));
    }

    await answer();
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Sign out: this token stops working at once, wherever it is held
// @route  POST /api/auth/logout
// @access Private
exports.logout = async (req, res) => {
  try {
    const { jti, exp } = req.auth || {};
    // Tokens issued before sign-out was recorded carry no jti; they simply run until they expire
    if (jti && typeof exp === 'number') {
      await RevokedToken.updateOne(
        { jti },
        { $setOnInsert: { jti, expiresAt: new Date(exp * 1000) } },
        { upsert: true }
      );
    }
    res.json({ message: 'Signed out' });
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Login user
// @route  POST /api/auth/login
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!isStr(email) || !isStr(password) || !email.trim() || !password) {
      return res.status(400).json({ message: 'Please provide email/username and password' });
    }

    // Every sign-in waits for it (instantly once made), so the first one after startup takes as long
    // whether or not the account exists
    const fallbackHash = await getDummyHash();
    const identifier = email.trim();
    const user = await User.findOne({
      $or: [
        { email: identifier.toLowerCase() },
        { username: identifier.toLowerCase() }
      ]
    });

    const passwordOk = await bcrypt.compare(password, user ? user.password : fallbackHash);
    if (user && passwordOk) {
      const userObj = user.toObject();
      delete userObj.password;
      res.json({ token: generateToken(user._id), user: userObj });
    } else {
      // Same message whether the user exists or not (no account enumeration)
      res.status(401).json({ message: 'Invalid email or password' });
    }
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Get current user
// @route  GET /api/auth/me
exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    res.json(user);
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Update user profile
// @route  PUT /api/auth/profile
exports.updateProfile = async (req, res) => {
  try {
    const textFields = ['name', 'phone', 'address', 'licenseNumber', 'emergencyContact', 'emergencyPhone', 'idProofType', 'idProofNumber'];
    for (const f of textFields) {
      if (req.body[f] !== undefined && (!isStr(req.body[f]) || req.body[f].length > 300)) {
        return res.status(400).json({ message: `Invalid value for ${f}` });
      }
    }
    if (req.body.name !== undefined && !req.body.name.trim()) return res.status(400).json({ message: 'Name cannot be empty' });
    const driverError = profileDriverError(req.body);
    if (driverError) return res.status(400).json({ message: driverError });
    if (req.body.marketingOptOut !== undefined && typeof req.body.marketingOptOut !== 'boolean') {
      return res.status(400).json({ message: 'Invalid value for marketingOptOut' });
    }
    const allowed = ['name', 'phone', 'address', 'licenseNumber', 'dateOfBirth',
      'drivingExperience', 'emergencyContact', 'emergencyPhone', 'idProofType', 'idProofNumber', 'marketingOptOut'];
    const updateData = {};
    allowed.forEach(field => {
      if (req.body[field] !== undefined) updateData[field] = req.body[field];
    });
    // A blank date of birth or experience clears it
    for (const field of ['dateOfBirth', 'drivingExperience']) {
      if (updateData[field] !== undefined && blank(updateData[field])) updateData[field] = null;
    }
    const user = await User.findByIdAndUpdate(req.user.id, updateData, { new: true, runValidators: true }).select('-password');
    res.json(user);
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Change password
// @route  PUT /api/auth/password
exports.changePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    if (!isStr(oldPassword) || !isStr(newPassword) || !oldPassword || !newPassword) {
      return res.status(400).json({ message: 'Please provide both old and new password' });
    }
    if (!PASSWORD_RULE.test(newPassword)) return res.status(400).json({ message: PASSWORD_MSG });

    const user = await User.findById(req.user.id);
    if (!(await bcrypt.compare(oldPassword, user.password))) {
      return res.status(400).json({ message: 'Current password is incorrect' });
    }

    user.password = await bcrypt.hash(newPassword, BCRYPT_COST);
    // Signs out every other session: tokens issued before this moment are rejected by protect()
    user.passwordChangedAt = new Date();
    user.passwordResetTokenHash = undefined;
    user.passwordResetExpires = undefined;
    await user.save();
    // A fresh token so this tab stays signed in
    res.json({ message: 'Password updated successfully', token: generateToken(user._id) });
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Email a password reset link
// @route  POST /api/auth/forgot-password
// @access Public (rate limited)
exports.forgotPassword = async (req, res) => {
  const startedAt = Date.now();
  // Same answer, after the same minimum time, whether or not the account exists (no account enumeration)
  const answer = async () => {
    await waitUntil(startedAt + FORGOT_MIN_MS);
    res.json({ message: FORGOT_MESSAGE });
  };
  try {
    const { email } = req.body;
    if (!isValidEmail(email)) return answer();

    const user = await User.findOne({ email: email.trim().toLowerCase() }).select('+passwordResetExpires');
    if (!user) return answer();

    // A link was sent less than a minute ago: don't flood the inbox
    const lastIssuedAt = user.passwordResetExpires ? user.passwordResetExpires.getTime() - RESET_TOKEN_MINUTES * 60 * 1000 : 0;
    if (Date.now() - lastIssuedAt < RESET_RESEND_GAP_MS) return answer();

    const token = crypto.randomBytes(32).toString('hex');
    await User.updateOne(
      { _id: user._id },
      { $set: { passwordResetTokenHash: sha256(token), passwordResetExpires: new Date(Date.now() + RESET_TOKEN_MINUTES * 60 * 1000) } }
    );

    const resetUrl = `${clientUrl()}/reset-password/${token}`;
    if (process.env.NODE_ENV !== 'production') {
      console.log(`🔑 Password reset link for ${user.email} (shown outside production only): ${resetUrl}`);
    }

    // Not awaited: the response time must not reveal whether the account exists
    if (typeof emailService.sendPasswordResetEmail === 'function') {
      Promise.resolve(emailService.sendPasswordResetEmail({ to: user.email, name: user.name, resetUrl }))
        .then((result) => {
          if (result && result.sent === false) console.warn(`⚠️ Password reset email not sent: ${result.error || 'email is not configured'}`);
        })
        .catch((err) => console.error('❌ Password reset email failed:', err.message));
    } else {
      console.warn('⚠️ Password reset email not sent: emailService.sendPasswordResetEmail is missing');
    }

    await answer();
  } catch (error) {
    handleError(res, error);
  }
};

// @desc   Set a new password with the emailed reset token
// @route  POST /api/auth/reset-password/:token
// @access Public (rate limited)
exports.resetPassword = async (req, res) => {
  try {
    const { token } = req.params;
    const { password } = req.body;
    if (!isStr(token) || !/^[a-f0-9]{64}$/.test(token)) return res.status(400).json(RESET_INVALID);
    if (!isStr(password) || !PASSWORD_RULE.test(password)) return res.status(400).json({ message: PASSWORD_MSG });

    const tokenHash = sha256(token);
    const valid = { passwordResetTokenHash: tokenHash, passwordResetExpires: { $gt: new Date() } };
    if (!(await User.exists(valid))) return res.status(400).json(RESET_INVALID);

    const hashedPassword = await bcrypt.hash(password, BCRYPT_COST);

    // Guarded on the token again, so one link can only ever be used once
    const user = await User.findOneAndUpdate(
      valid,
      {
        $set: { password: hashedPassword, passwordChangedAt: new Date() },
        $unset: { passwordResetTokenHash: 1, passwordResetExpires: 1 },
      },
      { new: true }
    );
    if (!user) return res.status(400).json(RESET_INVALID);

    res.json({ message: 'Your password has been reset. You can sign in with the new password now.' });
  } catch (error) {
    handleError(res, error);
  }
};
