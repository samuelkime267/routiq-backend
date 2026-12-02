import { NextFunction, Request, Response } from "express";
import { UserDocument } from "@/models/user.model";
import {
  issueEmailVerificationOtp,
  OTP_RESEND_COOLDOWN_SECONDS,
} from "@/services/auth";

export const sendVerificationEmail = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const user = req.user as UserDocument;

    await issueEmailVerificationOtp(user);

    res.status(200).json({
      message: "Verification email sent successfully",
      success: true,
      data: { retryAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS },
    });
  } catch (error) {
    next(error);
  }
};
