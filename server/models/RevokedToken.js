const mongoose = require('mongoose');

/**
 * Sign-in tokens ended by signing out (POST /api/auth/logout), by their jti.
 * Kept only until the token would have expired anyway, then MongoDB removes the record.
 */
const revokedTokenSchema = new mongoose.Schema({
  jti:       { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
});

revokedTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('RevokedToken', revokedTokenSchema);
