const jwt = require('jsonwebtoken');
const User = require('../models/User');
const RevokedToken = require('../models/RevokedToken');
const { isDbUnavailable, DB_DOWN_MESSAGE } = require('../utils/handleError');

const bearerToken = (req) => {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
};

/**
 * Resolves the signed-in user from a JWT.
 * Returns { user } on success, or { status, message } on failure:
 *  - 401 only when the token itself is bad (invalid, expired, signed out, issued before the last
 *    password change, or the account is gone). The client signs the user out on a 401.
 *  - 503 when the database cannot be reached, so a brief outage never signs anyone out.
 */
const resolveUser = async (token) => {
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return { status: 401, message: 'Not authorized, token failed' };
  }

  let user;
  let revoked = null;
  try {
    // Signed-out tokens are found by their jti (one indexed query, run alongside the user lookup).
    // Tokens issued before sign-out was recorded have no jti and run until they expire.
    const jti = typeof decoded.jti === 'string' ? decoded.jti : null;
    [user, revoked] = await Promise.all([
      User.findById(decoded.id).select('-password').lean(),
      jti ? RevokedToken.exists({ jti }) : null,
    ]);
  } catch (error) {
    if (isDbUnavailable(error)) return { status: 503, message: DB_DOWN_MESSAGE };
    if (error.name === 'CastError') return { status: 401, message: 'Not authorized, token failed' };
    console.error('Auth lookup failed:', error.message);
    return { status: 503, message: 'Could not verify your session right now. Please try again.' };
  }
  if (revoked) return { status: 401, message: 'You signed out of this session. Please sign in again.' };
  if (!user) return { status: 401, message: 'User not found' };

  // Tokens issued before the last password change (or reset) no longer work.
  // Whole seconds on both sides, so the fresh token issued in that same request stays valid.
  if (user.passwordChangedAt) {
    const changedAt = Math.floor(new Date(user.passwordChangedAt).getTime() / 1000);
    if (typeof decoded.iat !== 'number' || decoded.iat < changedAt) {
      return { status: 401, message: 'Your password was changed. Please sign in again.' };
    }
  }

  user.id = user._id.toString();
  return { user, auth: { jti: decoded.jti, exp: decoded.exp } };
};

const protect = async (req, res, next) => {
  const token = bearerToken(req);
  if (!token) return res.status(401).json({ message: 'Not authorized, no token' });

  const result = await resolveUser(token);
  if (!result.user) return res.status(result.status).json({ message: result.message });
  req.user = result.user;
  req.auth = result.auth; // the token's jti and expiry, for sign-out
  next();
};

// Attaches req.user when a valid token is sent; otherwise carries on as a guest
const optionalProtect = async (req, res, next) => {
  const token = bearerToken(req);
  if (token) {
    const result = await resolveUser(token);
    if (result.user) req.user = result.user;
  }
  next();
};

module.exports = { protect, optionalProtect };
