import { FRONTEND_URL, VENDOR_URL } from "@/config/env";
import { sendMail } from "@/lib/mail/mailer";
import { passwordResetTemplate } from "@/lib/mail/template";
import User from "@/models/user.model";
import { ResetPasswordSchemaType } from "@/schemas/auth";
import { generateToken } from "@/utils";
import { NextFunction, Request, Response } from "express";

/**
 * The response never varies with account state, so this endpoint cannot be used
 * to discover which emails are registered or which sign-in provider they use.
 */
const GENERIC_MESSAGE =
  "If an account exists for that email, a password reset link has been sent.";

export const sendResetPasswordLink = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { email } = req.body as ResetPasswordSchemaType;
    const user = await User.findOne({ email: email.toLowerCase() });

    // Non-local accounts and administrators cannot reset through this route.
    // The caller still receives the generic response.
    if (!user || user.authProvider !== "local" || user.role === "admin") {
      return res.status(200).json({
        message: GENERIC_MESSAGE,
        success: true,
      });
    }

    const { otpLastSentAt } = user;
    const now = new Date();
    const coolingDown =
      Boolean(otpLastSentAt) &&
      otpLastSentAt! > new Date(now.getTime() - 1 * 60 * 1000);

    if (coolingDown || user.otpAttempts >= 5) {
      return res.status(200).json({
        message: GENERIC_MESSAGE,
        success: true,
      });
    }

    if (
      otpLastSentAt &&
      otpLastSentAt < new Date(now.getTime() - 15 * 60 * 1000)
    ) {
      user.otpAttempts = 0;
    }

    const { token, hashedToken, expiresAt } = generateToken();

    user.passwordResetToken = hashedToken;
    user.passwordResetTokenExpiryDate = expiresAt;
    user.otpAttempts = user.otpAttempts + 1;
    user.otpLastSentAt = now;

    await user.save();

    // Auth is per host, so the link must open the app that owns this account.
    const appUrl = user.role === "vendor" ? VENDOR_URL : FRONTEND_URL;

    const { html, text } = passwordResetTemplate(
      `${appUrl}/auth/reset-password/${token}`,
    );

    await sendMail({
      to: user.email,
      subject: "Reset your Routiq password",
      html,
      text,
    });

    res.status(200).json({
      message: GENERIC_MESSAGE,
      success: true,
    });
  } catch (error) {
    next(error);
  }
};
