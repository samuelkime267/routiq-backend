import type { NextFunction, Request, Response } from "express";
import { permissionsForAdmin } from "@/config/permissions";
import Token from "@/models/token.model";
import type { UserDocument } from "@/models/user.model";
import { assertActiveAdmin } from "@/utils/adminAccess";
import {
  createError,
  generateJwtToken,
  hashKey,
  refreshTokenCookieOptions,
} from "@/utils";

/**
 * Rotates the admin refresh token. The presented token is denylisted before a
 * replacement is issued, so replaying a stolen cookie only works once.
 */
export const adminRefresh = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const admin = assertActiveAdmin(req.user as UserDocument);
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
          user: admin._id,
        },
      },
      { upsert: true },
    );

    const token = generateJwtToken(
      admin._id.toString(),
      false,
      Number(admin.tokenVersion) || 0,
    );

    res
      .cookie("refreshToken", token.refreshToken, refreshTokenCookieOptions)
      .status(200)
      .json({
        message: "Generated access token successfully",
        success: true,
        data: {
          accessToken: token.accessToken,
          permissions: permissionsForAdmin(admin),
        },
      });
  } catch (error) {
    next(error);
  }
};
