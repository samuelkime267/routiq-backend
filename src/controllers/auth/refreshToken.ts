import { UserDocument } from "@/models/user.model";
import Token from "@/models/token.model";
import { createError, generateJwtToken, hashKey, refreshTokenCookieOptions } from "@/utils";
import { tokenVersionOf } from "@/middleware/isAuthenticated.middleware";
import { NextFunction, Request, Response } from "express";

/**
 * Rotates the refresh token on every use.
 *
 * The presented token is added to the denylist before a new one is issued, so a
 * stolen token can be used at most once. Only the access token is returned in
 * the body; the new refresh token stays in the httpOnly cookie.
 */
export const refreshToken = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const user = req.user as UserDocument;
    const presented = req.cookies?.refreshToken as string | undefined;
    const tokenExpiryDate = req.tokenExpiryDate;

    if (!presented || !tokenExpiryDate) {
      throw createError("User not authenticated", 401);
    }

    await Token.updateOne(
      { refreshToken: hashKey(presented) },
      {
        $setOnInsert: {
          refreshToken: hashKey(presented),
          tokenExpiryDate,
          user: user._id,
        },
      },
      { upsert: true },
    );

    const token = generateJwtToken(
      user._id.toString(),
      false,
      tokenVersionOf(user),
    );

    res
      .cookie("refreshToken", token.refreshToken, refreshTokenCookieOptions)
      .status(200)
      .json({
        message: "Generated Access Token Successfully",
        success: true,
        data: { accessToken: token.accessToken },
      });
  } catch (error) {
    next(error);
  }
};
