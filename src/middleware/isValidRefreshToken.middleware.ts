import { Request, Response, NextFunction } from "express";
import { CustomError } from "@/types";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "@/config/env";
import User from "@/models/user.model";
import Token from "@/models/token.model";
import { hashKey } from "@/utils/hashKey";
import { JWT_ALGORITHM } from "@/utils/generateJwtToken";

const unauthorized = (message = "User not authenticated") => {
  const error = new Error(message) as CustomError;
  error.statusCode = 401;
  return error;
};

/**
 * Validates the httpOnly refresh cookie.
 *
 * The denylist stores `hashKey(token)`, never the raw bearer value, so a leaked
 * database cannot be replayed. The token's `ver` claim must also match the
 * account's current `tokenVersion`, which revokes every outstanding session
 * after a password reset, role change or suspension.
 */
export const isValidRefreshToken = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { refreshToken } = req.cookies;

    if (!refreshToken) {
      throw unauthorized();
    }

    const decodedData = jwt.verify(refreshToken, JWT_SECRET, {
      algorithms: [JWT_ALGORITHM],
    });
    if (
      typeof decodedData === "string" ||
      decodedData.type !== "refresh" ||
      !decodedData.id ||
      !decodedData.exp
    ) {
      throw unauthorized();
    }

    const expiryDate = new Date(decodedData.exp * 1000);
    req.tokenExpiryDate = expiryDate;

    const bannedToken = await Token.findOne({
      refreshToken: hashKey(refreshToken),
    });
    if (bannedToken) {
      throw unauthorized();
    }

    const user = await User.findById(decodedData.id);
    if (!user) {
      throw unauthorized();
    }

    if ((Number(decodedData.ver) || 0) !== (Number(user.tokenVersion) || 0)) {
      throw unauthorized();
    }

    if (user.status && user.status !== "active") {
      const error = new Error("Account is not active") as CustomError;
      error.statusCode = 403;
      throw error;
    }
    if (req.user && req.user._id.toString() !== user._id.toString()) {
      const error = new Error("User not authorized") as CustomError;
      error.statusCode = 400;
      throw error;
    }

    req.user = user;

    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      const authError = new Error("Invalid or expired token") as CustomError;
      authError.statusCode = 401;
      return next(authError);
    }

    next(error);
  }
};
