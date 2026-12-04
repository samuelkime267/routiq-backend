import { createError } from "@/utils/createError";

/**
 * Per-account sign-in lockout.
 *
 * The IP-based rate limiter stops a single client, but credential stuffing
 * spreads attempts across many addresses. Counting failures on the account
 * itself closes that gap. The counter resets on a successful sign-in and when
 * the lockout window expires.
 */
export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

export interface LockoutSubject {
  failedLoginAttempts?: number | null;
  loginLockedUntil?: Date | null;
  save?: () => Promise<unknown>;
}

export function loginLockedUntil(
  user: LockoutSubject,
  now: Date = new Date(),
): Date | null {
  const until = user.loginLockedUntil;
  if (!until) return null;

  return until.getTime() > now.getTime() ? until : null;
}

export function assertLoginNotLocked(
  user: LockoutSubject,
  now: Date = new Date(),
) {
  const until = loginLockedUntil(user, now);
  if (!until) return;

  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((until.getTime() - now.getTime()) / 1000),
  );

  throw createError(
    "Too many failed sign-in attempts. Please try again later.",
    429,
    { retryAfterSeconds },
  );
}

export async function registerFailedLogin(
  user: LockoutSubject,
  now: Date = new Date(),
) {
  const attempts = (Number(user.failedLoginAttempts) || 0) + 1;
  user.failedLoginAttempts = attempts;

  if (attempts >= MAX_FAILED_LOGIN_ATTEMPTS) {
    user.loginLockedUntil = new Date(now.getTime() + LOGIN_LOCKOUT_MS);
    user.failedLoginAttempts = 0;
  }

  await user.save?.();
}

export async function clearFailedLogins(
  user: LockoutSubject,
): Promise<boolean> {
  const hadFailures =
    (Number(user.failedLoginAttempts) || 0) > 0 ||
    Boolean(user.loginLockedUntil);

  user.failedLoginAttempts = 0;
  user.loginLockedUntil = null;

  // Callers that already persist the document (for example admin login, which
  // stamps `lastLoginAt`) let their own `save()` write these fields.
  return hadFailures;
}
