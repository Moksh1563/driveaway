const mongoose = require('mongoose');

/**
 * A sign-up waiting for its emailed 6-digit code (POST /api/auth/register).
 * The account itself is only created once the code is confirmed, so an address nobody can read
 * never becomes an account. MongoDB removes the record by itself once expiresAt has passed.
 */
const pendingSignupSchema = new mongoose.Schema({
  email:        { type: String, required: true, unique: true, lowercase: true, trim: true },
  username:     { type: String, required: true },
  name:         { type: String, required: true },
  phone:        { type: String, default: '' },
  // bcrypt hash, exactly what the account will store; the plain password is never kept
  passwordHash: { type: String, required: true },
  // HMAC of the code (keyed with the server secret and a per-record salt); never the code itself
  codeHash:     { type: String, required: true },
  codeSalt:     { type: String, required: true },
  // sha256 of the secret given only to the browser that started this sign-up; verify and resend need it
  sessionHash:  { type: String, required: true },
  attempts:     { type: Number, default: 0 },
  lastSentAt:   { type: Date, required: true },
  expiresAt:    { type: Date, required: true },
}, { timestamps: true });

// TTL index: deleted shortly after it expires (MongoDB's sweeper runs about once a minute)
pendingSignupSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('PendingSignup', pendingSignupSchema);
