import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { permissionsForAdmin } from "@/config/permissions";
import { auditActorFromUser, recordAudit, requestMetadata } from "@/lib/audit";
import User from "@/models/user.model";
import type { AdminLoginSchemaType } from "@/schemas/admin";
import { createError } from "@/utils/createError";
import {
  assertAdminLoginAllowed,
  syncAdminStatusFields,
} from "@/utils/adminAccess";
import { generateJwtToken, refreshTokenCookieOptions } from "@/utils";
import {
  assertLoginNotLocked,
  clearFailedLogins,
  registerFailedLogin,
} from "@/services/auth/loginLockout";

const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  "routiq-invalid-admin-placeholder",
  10,
);

const INVALID_CREDENTIALS = "Invalid email or password";

export const adminLogin = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { email, password } = req.body as AdminLoginSchemaType;
    const user = await User.findOne({
      email: email.toLowerCase(),
    }).select("+password");

    const canUsePassword =
      Boolean(user?.password) && user?.authProvider === "local";
    const passwordHash = canUsePassword
      ? (user!.password as string)
      : DUMMY_PASSWORD_HASH;
    const passwordMatches = await bcrypt.compare(password, passwordHash);

    if (!user) {
      throw createError(INVALID_CREDENTIALS, 401);
    }

    // An invited administrator has no password yet; the invitation link is the
    // only way in. This is actionable and cannot be used to probe for ordinary
    // accounts.
    if (user.adminStatus === "INVITED" && !canUsePassword) {
      throw createError(
        "Your admin invitation has not been accepted yet. Use the invitation link to set a password.",
        403,
      );
    }

    assertLoginNotLocked(user);

    if (!canUsePassword || !passwordMatches) {
      await registerFailedLogin(user);
      throw createError(INVALID_CREDENTIALS, 401);
    }

    // The password is proven before any role-specific error is returned.
    if (user.role !== "admin" || !user.adminRole) {
      throw createError(INVALID_CREDENTIALS, 401);
    }

    assertAdminLoginAllowed(user);

    // Keep the lifecycle fields consistent even for legacy admin records that
    // were created before administrative statuses existed.
    if (user.adminStatus !== "ACTIVE") {
      Object.assign(user, syncAdminStatusFields("ACTIVE"));
    }

    await clearFailedLogins(user);
    user.lastLoginAt = new Date();
    await user.save();

    await recordAudit({
      actor: auditActorFromUser(user),
      action: "admin.login",
      entityType: "admin",
      entityId: user._id,
      entityLabel: user.name,
      previousState: null,
      newState: { lastLoginAt: user.lastLoginAt.toISOString() },
      request: requestMetadata(req),
    });

    const token = generateJwtToken(
      user._id,
      false,
      Number(user.tokenVersion) || 0,
    );

    res
      .cookie("refreshToken", token.refreshToken, refreshTokenCookieOptions)
      .status(200)
      .json({
        message: "Admin logged in successfully",
        success: true,
        data: {
          user,
          token: { accessToken: token.accessToken },
          permissions: permissionsForAdmin(user),
        },
      });
  } catch (error) {
    next(error);
  }
};
