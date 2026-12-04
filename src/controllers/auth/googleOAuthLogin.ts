import crypto from "node:crypto";
import { NextFunction, Request, Response } from "express";
import passport from "passport";
import { NODE_ENV } from "@/config/env";

export const OAUTH_STATE_COOKIE = "routiqOAuthState";
export const OAUTH_STATE_MAX_AGE = 10 * 60 * 1000;

export const oauthStateCookieOptions = {
  httpOnly: true,
  secure: NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/api/v1/auth",
  maxAge: OAUTH_STATE_MAX_AGE,
};

/**
 * Starts the Google flow with a per-attempt `state` nonce.
 *
 * The nonce is stored in an httpOnly cookie and echoed back by Google. The
 * callback rejects any response whose state does not match, which stops an
 * attacker from completing a login with their own Google account (OAuth CSRF /
 * login CSRF).
 */
export const googleOAuthLogin = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const state = crypto.randomBytes(32).toString("base64url");

  res.cookie(OAUTH_STATE_COOKIE, state, oauthStateCookieOptions);

  passport.authenticate("google", {
    scope: ["profile", "email"],
    session: false,
    state,
  })(req, res, next);
};
