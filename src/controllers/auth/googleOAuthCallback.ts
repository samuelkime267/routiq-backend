import crypto from "node:crypto";
import { FRONTEND_URL, NODE_ENV } from "@/config/env";
import { UserDocument } from "@/models/user.model";
import { CustomError } from "@/types";
import { generateJwtToken, refreshTokenCookieOptions } from "@/utils";
import { NextFunction, Request, Response } from "express";
import passport from "passport";
import { OAUTH_STATE_COOKIE } from "./googleOAuthLogin";

const clearOauthStateCookieOptions = {
  httpOnly: true,
  secure: NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/api/v1/auth",
};

/**
 * Serialises a value for embedding in an inline script. `<` is escaped so a
 * string containing `</script>` cannot terminate the block, and the U+2028/2029
 * line separators are escaped because they are invalid in JavaScript strings.
 */
function inlineJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function renderCallbackPage(
  res: Response,
  statusCode: number,
  payload: Record<string, unknown>,
) {
  const nonce = crypto.randomBytes(16).toString("base64");
  const message = inlineJson(payload);
  const origin = inlineJson(FRONTEND_URL);
  const heading =
    payload.status === "success"
      ? "Sign-in complete. You can close this tab."
      : "Authentication failed. You can close this tab.";

  res
    .status(statusCode)
    .set({
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    })
    .type("html")
    .send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Routiq sign-in</title>
  </head>
  <body>
    <p>${heading}</p>
    <script nonce="${nonce}">
      (function () {
        var payload = ${message};
        try {
          if (window.opener) {
            window.opener.postMessage(payload, ${origin});
          }
        } catch (error) {
          /* The opener may have navigated away; closing is still safe. */
        }
        window.close();
      })();
    </script>
  </body>
</html>`);
}

/* This is for new tab pop up */
export const googleOAuthCallback = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const expectedState = req.cookies?.[OAUTH_STATE_COOKIE] as string | undefined;
  const presentedState =
    typeof req.query.state === "string" ? req.query.state : "";

  res.clearCookie(OAUTH_STATE_COOKIE, clearOauthStateCookieOptions);

  const stateMatches =
    Boolean(expectedState) &&
    expectedState!.length === presentedState.length &&
    crypto.timingSafeEqual(
      Buffer.from(expectedState!),
      Buffer.from(presentedState),
    );

  if (!stateMatches) {
    return renderCallbackPage(res, 400, {
      status: "error",
      message: "Invalid or expired sign-in attempt. Please try again.",
      statusCode: 400,
      success: false,
      from: "oauth",
    });
  }

  passport.authenticate(
    "google",
    { session: false },
    (err: CustomError, user: UserDocument) => {
      if (err || !user) {
        return renderCallbackPage(res, err?.statusCode || 400, {
          status: "error",
          message: err?.message || "Authentication failed",
          statusCode: err?.statusCode || 400,
          success: false,
          from: "oauth",
        });
      }

      const token = generateJwtToken(
        user._id,
        false,
        Number(user.tokenVersion) || 0,
      );

      res.cookie("refreshToken", token.refreshToken, refreshTokenCookieOptions);

      return renderCallbackPage(res, 200, {
        status: "success",
        from: "oauth",
        success: true,
      });
    },
  )(req, res, next);
};
