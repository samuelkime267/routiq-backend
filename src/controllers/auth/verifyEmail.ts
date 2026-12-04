import { UserDocument } from "@/models/user.model";
import { NextFunction, Request, Response } from "express";
import { hashKey } from "@/utils";
import {
  MAX_OTP_VERIFY_ATTEMPTS,
  OTP_VERIFY_LOCKOUT_MS,
} from "@/services/auth/emailVerification";

const invalidCode = (res: Response) =>
  res.status(400).json({
    message: "Invalid or expired token",
    success: false,
  });

export const verifyEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { token } = req.params;
    const user = req.user as UserDocument;

    if (user.isEmailVerified) {
      return res.status(400).json({
        message: "Email is already verified.",
        success: false,
      });
    }

    const now = new Date();

    if (user.otpLockedUntil && user.otpLockedUntil > now) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((user.otpLockedUntil.getTime() - now.getTime()) / 1000),
      );

      return res.status(429).json({
        message: "Too many incorrect codes. Please try again later.",
        success: false,
        retryAfterSeconds,
      });
    }

    if (typeof token !== "string") {
      return res.status(400).json({
        message: "Invalid token format",
        success: false,
      });
    }

    const hashedOtp = hashKey(token);
    const expired =
      !user.emailVerificationTokenExpiryDate ||
      user.emailVerificationTokenExpiryDate.getTime() <= now.getTime();

    if (expired || user.emailVerificationToken !== hashedOtp) {
      // Count every wrong or expired attempt and lock the account before the
      // short numeric code can be brute-forced.
      user.otpFailedAttempts = (Number(user.otpFailedAttempts) || 0) + 1;

      if (user.otpFailedAttempts >= MAX_OTP_VERIFY_ATTEMPTS) {
        user.otpFailedAttempts = 0;
        user.otpLockedUntil = new Date(
          now.getTime() + OTP_VERIFY_LOCKOUT_MS,
        );
      }

      await user.save();

      return invalidCode(res);
    }

    user.isEmailVerified = true;
    user.emailVerificationToken = undefined;
    user.emailVerificationTokenExpiryDate = undefined;
    user.otpLastSentAt = undefined;
    user.otpAttempts = 0;
    user.otpFailedAttempts = 0;
    user.otpLockedUntil = null;

    await user.save();

    res.status(200).json({
      message: "Email verified successfully",
      success: true,
    });
  } catch (error) {
    next(error);
  }
};
