import { sendMail } from "@/lib/mail/mailer";
import { emailVerificationTemplate } from "@/lib/mail/template";
import { UserDocument } from "@/models/user.model";
import { createError, generateOtp } from "@/utils";

/** Seconds a caller must wait before requesting another OTP. */
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

/** Wrong codes allowed before verification is temporarily locked. */
export const MAX_OTP_VERIFY_ATTEMPTS = 5;
export const OTP_VERIFY_LOCKOUT_MS = 15 * 60 * 1000;

interface IssueOtpOptions {
  /** When true (default), reject a resend inside the cooldown window. */
  enforceCooldown?: boolean;
}

/**
 * Mint a fresh email-verification OTP, persist its hash and email it.
 *
 * Registration calls this straight after creating the account so the user never
 * has to ask for the first code. The resend endpoint calls it again with the
 * cooldown enforced.
 */
export async function issueEmailVerificationOtp(
  user: UserDocument,
  { enforceCooldown = true }: IssueOtpOptions = {},
) {
  if (user.isEmailVerified) {
    throw createError("Email is already verified.", 400);
  }

  const now = new Date();

  if (user.otpLockedUntil && user.otpLockedUntil > now) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((user.otpLockedUntil.getTime() - now.getTime()) / 1000),
    );

    throw createError(
      "Too many incorrect codes. Please try again later.",
      429,
      { retryAfterSeconds },
    );
  }

  const cooldownFloor = new Date(
    now.getTime() - OTP_RESEND_COOLDOWN_SECONDS * 1000,
  );

  if (enforceCooldown && user.otpLastSentAt && user.otpLastSentAt > cooldownFloor) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(
        (user.otpLastSentAt.getTime() +
          OTP_RESEND_COOLDOWN_SECONDS * 1000 -
          now.getTime()) /
          1000,
      ),
    );

    throw createError(
      `Please wait ${retryAfterSeconds}s before requesting another code.`,
      429,
      { retryAfterSeconds },
    );
  }

  if (
    user.otpLastSentAt &&
    user.otpLastSentAt < new Date(now.getTime() - 15 * 60 * 1000)
  ) {
    user.otpAttempts = 0;
  }

  if (user.otpAttempts >= 5) {
    throw createError("Too many OTP requests. Please try again later.", 429);
  }

  const { otp, hashedOtp, expiresAt } = generateOtp();

  user.emailVerificationToken = hashedOtp;
  user.emailVerificationTokenExpiryDate = expiresAt;
  user.otpAttempts = user.otpAttempts + 1;
  user.otpLastSentAt = now;

  await user.save();

  const { html, text } = emailVerificationTemplate(otp);

  await sendMail({
    to: user.email,
    subject: "Verify your Routiq email",
    html,
    text,
  });

  return { expiresAt, retryAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS };
}
