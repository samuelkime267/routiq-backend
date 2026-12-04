import { Types } from "mongoose";
import {
  JWT_ACCESS_EXPIRES_IN,
  JWT_REFRESH_EXPIRES_IN,
  JWT_SECRET,
} from "../config/env";
import jwt from "jsonwebtoken";

/** Access and refresh tokens are always signed with HMAC-SHA256. */
export const JWT_ALGORITHM = "HS256" as const;

// overloads
export function generateJwtToken(
  _id: string | Types.ObjectId,
  onlyAccess: true,
  tokenVersion?: number,
): { accessToken: string };

export function generateJwtToken(
  _id: string | Types.ObjectId,
  onlyAccess?: false,
  tokenVersion?: number,
): { accessToken: string; refreshToken: string };

// implementation
export function generateJwtToken(
  _id: string | Types.ObjectId,
  onlyAccess = false,
  tokenVersion = 0,
) {
  if (typeof _id !== "string") _id = _id.toString();

  // `ver` binds the token to the account's current token version. Bumping the
  // user's `tokenVersion` (password reset, role change, suspension) revokes
  // every token minted before it.
  const payload = { id: _id, ver: Number(tokenVersion) || 0 };

  const accessToken = jwt.sign({ ...payload, type: "access" }, JWT_SECRET, {
    expiresIn: JWT_ACCESS_EXPIRES_IN,
    algorithm: JWT_ALGORITHM,
  });

  if (onlyAccess) {
    return { accessToken };
  }

  const refreshToken = jwt.sign({ ...payload, type: "refresh" }, JWT_SECRET, {
    expiresIn: JWT_REFRESH_EXPIRES_IN,
    algorithm: JWT_ALGORITHM,
  });

  return {
    accessToken,
    refreshToken,
  };
}
