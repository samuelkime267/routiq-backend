import type mongoose from "mongoose";

/**
 * Narrows an untyped id to the reference type Mongoose expects.
 *
 * Application code often receives ids as `unknown` (for example from a request
 * parameter or a lean projection). Mongoose still casts strings at runtime, so
 * this helper only satisfies the stricter schema types without changing
 * behaviour.
 */
export function asObjectId(
  value: unknown,
): mongoose.Types.ObjectId | null {
  if (value === null || value === undefined || value === "") return null;

  return value as mongoose.Types.ObjectId;
}
