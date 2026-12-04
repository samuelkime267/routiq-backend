import { NextFunction, Request, Response } from "express";
import { RegisterSchemaType } from "@/schemas/auth";
import User from "@/models/user.model";
import { generateJwtToken, refreshTokenCookieOptions, createError } from "@/utils";
import { actorFromUser, recordActivity } from "@/lib/activity";
import { issueEmailVerificationOtp } from "@/services/auth";
import bcrypt from "bcryptjs";
import { createLogger } from "@/lib/logger";

const log = createLogger("auth");

export const register = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { email, name, username, password, role } =
      req.body as RegisterSchemaType;
    const normalizedEmail = email.toLowerCase();
    const normalizedUsername = username.toLowerCase();

    const existingUserEmail = await User.findOne({ email: normalizedEmail });
    const existingUserUsername = await User.findOne({
      username: normalizedUsername,
    });

    // A single message for either collision: separate "email exists" and
    // "username exists" responses would let an attacker map registered emails.
    if (existingUserEmail || existingUserUsername) {
      throw createError("An account with these details already exists", 400);
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    let user;
    try {
      user = await User.create({
        email: normalizedEmail,
        name,
        username: normalizedUsername,
        password: hashedPassword,
        role,
      });
    } catch (createError_) {
      // Handles the race where two requests pass the lookup above at once.
      if ((createError_ as { code?: number }).code === 11000) {
        throw createError("An account with these details already exists", 400);
      }
      throw createError_;
    }

    const token = generateJwtToken(user._id, false, 0);

    // The first code goes out with the account so the user never has to ask for
    // it. A mail outage must not fail registration: the resend endpoint can
    // issue a fresh code later.
    let verificationEmailSent = false;

    try {
      await issueEmailVerificationOtp(user, { enforceCooldown: false });
      verificationEmailSent = true;
    } catch (mailError) {
      log.warn("Could not send the first verification code", {
        userId: user._id.toString(),
        err: mailError,
      });
    }

    if (user.role === "vendor") {
      await recordActivity({
        type: "vendor_registered",
        title: "New vendor registered",
        description: `${user.name} joined the marketplace as a vendor.`,
        actor: actorFromUser(user),
        subject: { type: "vendor", id: user._id, label: user.name },
        href: `/vendors?search=${encodeURIComponent(user.email)}`,
      });
    }

    res
      .cookie("refreshToken", token.refreshToken, refreshTokenCookieOptions)
      .status(201)
      .json({
        message: "User created successfully",
        success: true,
        data: {
          user,
          token: { accessToken: token.accessToken },
          verificationEmailSent,
        },
      });
  } catch (error) {
    next(error);
  }
};
