import { Router } from "express";
import {
  register,
  login,
  logout,
  refreshToken,
  googleOAuthCallback,
  googleOAuthLogin,
  sendVerificationEmail,
  verifyEmail,
  sendResetPasswordLink,
  resetPassword,
} from "@/controllers/auth";
import {
  loginValidator,
  registerValidator,
  sendResetPasswordLinkValidator,
  updatePasswordValidator,
} from "@/validators/auth.validator";
import {
  adminLoginValidator,
  adminResetPasswordValidator,
  acceptAdminInvitationValidator,
} from "@/validators/admin.validator";
import {
  adminLogin,
  adminLogout,
  adminRefresh,
  adminMe,
  adminForgotPassword,
  adminResetPassword,
  adminAcceptInvitation,
} from "@/controllers/admin";
import {
  forgotPasswordRateLimiter,
  isValidRefreshToken,
  isAuthenticated,
  loginRateLimiter,
  otpRateLimiter,
  refreshRateLimiter,
  registerRateLimiter,
  requireAdmin,
} from "@/middleware";

const authRouter = Router();

authRouter.post("/register", registerRateLimiter, registerValidator, register);
authRouter.post("/login", loginRateLimiter, loginValidator, login);
authRouter.post(
  "/logout",
  refreshRateLimiter,
  isAuthenticated,
  isValidRefreshToken,
  logout,
);
authRouter.post("/refresh-token", refreshRateLimiter, isValidRefreshToken, refreshToken);
authRouter.get("/google", loginRateLimiter, googleOAuthLogin);
authRouter.get("/google/callback", googleOAuthCallback);
authRouter.post(
  "/verify-email",
  isAuthenticated,
  otpRateLimiter,
  sendVerificationEmail,
);
authRouter.get(
  "/verify-email/:token",
  isAuthenticated,
  otpRateLimiter,
  verifyEmail,
);

authRouter.post(
  "/forgot-password",
  forgotPasswordRateLimiter,
  sendResetPasswordLinkValidator,
  sendResetPasswordLink,
);
authRouter.post(
  "/reset-password/:token",
  forgotPasswordRateLimiter,
  updatePasswordValidator,
  resetPassword,
);

// Administrative authentication. These routes share the JWT/refresh-cookie
// infrastructure, but enforce the admin lifecycle and permissions.
authRouter.post(
  "/admin/login",
  loginRateLimiter,
  adminLoginValidator,
  adminLogin,
);
authRouter.post(
  "/admin/logout",
  refreshRateLimiter,
  isAuthenticated,
  requireAdmin,
  isValidRefreshToken,
  adminLogout,
);
authRouter.post(
  "/admin/refresh",
  refreshRateLimiter,
  isValidRefreshToken,
  requireAdmin,
  adminRefresh,
);
authRouter.get("/admin/me", isAuthenticated, requireAdmin, adminMe);
authRouter.post(
  "/admin/forgot-password",
  forgotPasswordRateLimiter,
  sendResetPasswordLinkValidator,
  adminForgotPassword,
);
authRouter.post(
  "/admin/reset-password/:token",
  forgotPasswordRateLimiter,
  adminResetPasswordValidator,
  adminResetPassword,
);
authRouter.post(
  "/admin/accept-invitation",
  loginRateLimiter,
  acceptAdminInvitationValidator,
  adminAcceptInvitation,
);

export default authRouter;
