const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { OAuth2Client } = require('google-auth-library');
const User = require('../models/User');
const handleError = require('../utils/handleError');
const { isValidEmail } = require('../middleware/securityMiddleware');
const { generateToken, BCRYPT_COST } = require('./authController');

// Sign in with Google: the website gets an ID token from Google Identity Services and sends it here.
// The token is checked against Google's public keys and this site's client id, so only tokens Google
// issued for this website are accepted. Off (503) until GOOGLE_CLIENT_ID is set.
const googleClientId = () => (process.env.GOOGLE_CLIENT_ID || '').trim();
const MAX_CREDENTIAL_LENGTH = 4096;
const MAX_NAME_LENGTH = 80;
const USERNAME_ATTEMPTS = 5;
const NOT_SET_UP = 'Sign in with Google is not set up on this server.';
const FAILED = 'Google sign-in failed. Please try again.';
// An ID token is a JWT: three base64url parts. Anything else is refused without asking Google.
const JWT_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]+$/;

let oauthClient = null;
const getOAuthClient = () => {
  if (!oauthClient) oauthClient = new OAuth2Client();
  return oauthClient;
};

/** Checks the ID token. Resolves to Google's claims, or null when the token is not valid for this site. */
const verifyGoogleToken = async (credential, audience) => {
  try {
    const ticket = await getOAuthClient().verifyIdToken({ idToken: credential, audience });
    return ticket.getPayload() || null;
  } catch {
    return null;
  }
};

// A username from the email's first part, kept to the sign-up rule (3-30 of a-z 0-9 _ .)
const baseUsername = (email) => {
  const cleaned = email.split('@')[0].toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 24);
  return cleaned.length >= 3 ? cleaned : `driver${cleaned}`;
};
const withSuffix = (base, attempt) => (attempt === 0 ? base : `${base}${crypto.randomInt(1000, 1000000)}`);

const safeAvatar = (url) => (typeof url === 'string' && url.startsWith('https://') && url.length <= 500 ? url : '');

// A new account for a Google user. Its password is random and never shown, so the account can only
// be opened with Google until the owner sets a password through "Forgot password".
const createGoogleUser = async ({ sub, email, name, picture }) => {
  const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), BCRYPT_COST);
  const base = baseUsername(email);
  for (let attempt = 0; attempt < USERNAME_ATTEMPTS; attempt += 1) {
    const username = withSuffix(base, attempt);
    if (await User.exists({ username })) continue;
    try {
      return await User.create({
        username,
        name: (name || base).trim().slice(0, MAX_NAME_LENGTH) || base,
        email,
        password,
        googleId: sub,
        avatar: safeAvatar(picture),
      });
    } catch (err) {
      // Another request took this username (or this email) at the same moment: try again
      if (!(err && err.code === 11000)) throw err;
      const raced = await User.findOne({ $or: [{ googleId: sub }, { email }] });
      if (raced) return raced;
    }
  }
  throw new Error('Could not pick a free username for this Google account');
};

// Addresses only Google can hand out. For any other domain, whoever controls the domain (a company's
// Workspace admin, or the next owner of an expired domain) can create a Google account for an
// address that already has a Driveaway account, so those are never linked automatically.
const GOOGLE_OWNED_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
const isGoogleOwnedEmail = (email) => GOOGLE_OWNED_DOMAINS.has(email.split('@').pop());

const OTHER_GOOGLE_ACCOUNT = 'This email is linked to a different Google account. Sign in with that account or with your password.';
const USE_PASSWORD = 'An account with this email already exists. Sign in with your email and password.';

// Links an existing account to this Google user, unless another Google account got there first.
// Resolves to true when the account is linked to this Google user.
const linkGoogleId = async (userId, sub) => {
  const result = await User.updateOne({ _id: userId, googleId: { $exists: false } }, { $set: { googleId: sub } });
  if (result.matchedCount === 1) return true;
  const now = await User.findById(userId).select('+googleId');
  return Boolean(now && now.googleId === sub);
};

// The account for this Google user: already linked, an existing Gmail account with the same (Google
// verified) email which is linked now, or a new one. Otherwise { user: null, refusal } says why not.
const findOrCreateUser = async (claims) => {
  const linked = await User.findOne({ googleId: claims.sub });
  if (linked) return { user: linked, created: false };

  const byEmail = await User.findOne({ email: claims.email }).select('+googleId');
  if (!byEmail) return { user: await createGoogleUser(claims), created: true };

  if (byEmail.googleId && byEmail.googleId !== claims.sub) return { user: null, refusal: OTHER_GOOGLE_ACCOUNT };
  if (!isGoogleOwnedEmail(claims.email)) return { user: null, refusal: USE_PASSWORD };
  if (!(await linkGoogleId(byEmail._id, claims.sub))) return { user: null, refusal: OTHER_GOOGLE_ACCOUNT };
  return { user: byEmail, created: false };
};

// @desc   Whether Sign in with Google is on, and the client id the website needs to show the button
// @route  GET /api/auth/google/config
// @access Public
exports.googleConfig = (req, res) => {
  const clientId = googleClientId();
  res.set('Cache-Control', 'no-store');
  res.json({ enabled: Boolean(clientId), clientId: clientId || null });
};

// @desc   Sign in (or sign up) with a Google ID token
// @route  POST /api/auth/google
// @access Public (rate limited)
exports.googleLogin = async (req, res) => {
  try {
    const audience = googleClientId();
    if (!audience) return res.status(503).json({ message: NOT_SET_UP });

    const { credential } = req.body || {};
    if (typeof credential !== 'string' || !credential || credential.length > MAX_CREDENTIAL_LENGTH) {
      return res.status(400).json({ message: 'Missing Google sign-in token' });
    }
    if (!JWT_SHAPE.test(credential)) return res.status(401).json({ message: FAILED });

    const payload = await verifyGoogleToken(credential, audience);
    if (!payload || !payload.sub || !isValidEmail(payload.email)) return res.status(401).json({ message: FAILED });
    // Only an address Google has confirmed may open (or be linked to) an account with that email
    if (payload.email_verified !== true) {
      return res.status(401).json({ message: 'Your Google account email is not verified. Verify it with Google, or sign in with your password.' });
    }

    const claims = { sub: String(payload.sub), email: payload.email.trim().toLowerCase(), name: payload.name, picture: payload.picture };
    const { user, created, refusal } = await findOrCreateUser(claims);
    if (!user) return res.status(409).json({ message: refusal });

    const userObj = user.toObject();
    delete userObj.password;
    delete userObj.googleId;
    res.status(created ? 201 : 200).json({ token: generateToken(user._id), user: userObj, created });
  } catch (error) {
    handleError(res, error);
  }
};
