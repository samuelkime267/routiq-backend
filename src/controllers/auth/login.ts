import { NextFunction, Request, Response } from "express";
import { LoginSchemaType } from "@/schemas/auth";
import User from "@/models/user.model";
import { createError, generateJwtToken, refreshTokenCookieOptions } from "@/utils";
import {
  assertLoginNotLocked,
  clearFailedLogins,
  registerFailedLogin,
} from "@/services/auth";
import bcrypt from "bcryptjs";

/**
 * Compared against when the email is unknown so the response time does not
 * reveal whether an account exists.
 */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  "routiq-invalid-account-placeholder",
  10,
);

const INVALID_CREDENTIALS = "Invalid email or password";

export const login = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { email, password } = req.body as LoginSchemaType;
    const existingUser = await User.findOne({
      email: email.toLowerCase(),
    }).select("+password");

    // Always perform a bcrypt comparison, even for an unknown email, so the
    // timing of the two branches is comparable.
    const canUsePassword =
      Boolean(existingUser?.password) &&
      existingUser?.authProvider === "local";
    const passwordHash = canUsePassword
      ? (existingUser!.password as string)
      : DUMMY_PASSWORD_HASH;

    const isPasswordCorrect = await bcrypt.compare(password, passwordHash);

    if (!existingUser) {
      throw createError(INVALID_CREDENTIALS, 401);
    }

    assertLoginNotLocked(existingUser);

    if (!canUsePassword || !isPasswordCorrect) {
      await registerFailedLogin(existingUser);
      throw createError(INVALID_CREDENTIALS, 401);
    }

    // The credential is proven before any account-type message is returned, so
    // an unauthenticated caller cannot use these errors to enumerate accounts.
    if (existingUser.role === "admin") {
      throw createError(
        "Administrators must sign in through the admin console",
        403,
      );
    }

    if (existingUser.status && existingUser.status !== "active") {
      throw createError("Account is not active", 403);
    }

    await clearFailedLogins(existingUser);
    await existingUser.save();

    const token = generateJwtToken(
      existingUser._id,
      false,
      Number(existingUser.tokenVersion) || 0,
    );

    res
      .cookie("refreshToken", token.refreshToken, refreshTokenCookieOptions)
      .status(200)
      .json({
        message: "User logged in successfully",
        success: true,
        data: { user: existingUser, token: { accessToken: token.accessToken } },
      });
  } catch (error) {
    next(error);
  }
};
