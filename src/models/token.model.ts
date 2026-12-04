import mongoose from "mongoose";

/**
 * Refresh-token denylist. Despite the field name, `refreshToken` stores the
 * HMAC hash of the token (see `hashKey`), never the bearer value itself, so a
 * database leak cannot be replayed as a session.
 */
const tokenSchema = new mongoose.Schema({
  refreshToken: {
    type: String,
    required: true,
    unique: true,
  },
  tokenExpiryDate: {
    type: Date,
    required: true,
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
});

/**
 * Denylist entries only need to live until the token they revoke expires.
 * MongoDB removes them automatically after `tokenExpiryDate`, keeping the
 * collection from growing without bound.
 */
tokenSchema.index({ tokenExpiryDate: 1 }, { expireAfterSeconds: 0 });

const Token = mongoose.model("Token", tokenSchema);

export default Token;
