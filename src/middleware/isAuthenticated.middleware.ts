import { Request, Response, NextFunction } from "express";
import { CustomError } from "../types";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "../config/env";
import User from "../models/user.model";
import { JWT_ALGORITHM } from "../utils/generateJwtToken";

const unauthorized = () => {
  const error = new Error("User not authenticated") as CustomError;
  error.statusCode = 401;
  return error;
};

/** Legacy documents have no `tokenVersion`; treat them as version zero. */
export const tokenVersionOf = (user: { tokenVersion?: number | null }) =>
  Number(user.tokenVersion) || 0;

export const isAuthenticated = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    if (!req.headers.authorization) {
      throw unauthorized();
    }

    const token = req.headers.authorization.split(" ")[1];

    if (!req.headers.authorization.startsWith("Bearer") || !token) {
      throw unauthorized();
    }

    // Pinning the algorithm prevents `alg` confusion attacks (for example an
    // attacker submitting an unsigned "none" token).
    const decodedData = jwt.verify(token, JWT_SECRET, {
      algorithms: [JWT_ALGORITHM],
    });
    if (
      typeof decodedData === "string" ||
      decodedData.type !== "access" ||
      !decodedData.id
    ) {
      throw unauthorized();
    }

    const user = await User.findById(decodedData.id);
    if (!user) {
      throw unauthorized();
    }

    // Tokens minted before a password reset, role change or suspension carry an
    // older version and are rejected even though they have not expired.
    if ((Number(decodedData.ver) || 0) !== tokenVersionOf(user)) {
      throw unauthorized();
    }

    if (user.status && user.status !== "active") {
      const error = new Error("Account is not active") as CustomError;
      error.statusCode = 403;
      throw error;
    }

    req.user = user;

    next();
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) {
      const authError = new Error("User not authenticated") as CustomError;
      authError.statusCode = 401;
      return next(authError);
    }

    next(error);
  }
};
