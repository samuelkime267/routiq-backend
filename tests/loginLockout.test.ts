import { describe, expect, it, vi } from "vitest";
import {
  LOGIN_LOCKOUT_MS,
  MAX_FAILED_LOGIN_ATTEMPTS,
  assertLoginNotLocked,
  clearFailedLogins,
  loginLockedUntil,
  registerFailedLogin,
} from "@/services/auth/loginLockout";

const subject = (overrides: Record<string, unknown> = {}) => ({
  failedLoginAttempts: 0,
  loginLockedUntil: null as Date | null,
  save: vi.fn(async () => undefined),
  ...overrides,
});

describe("per-account login lockout", () => {
  it("counts failures and persists the account", async () => {
    const user = subject();

    await registerFailedLogin(user);

    expect(user.failedLoginAttempts).toBe(1);
    expect(user.loginLockedUntil).toBeNull();
    expect(user.save).toHaveBeenCalled();
  });

  it("locks the account after the maximum number of failures", async () => {
    const now = new Date("2026-12-03T10:00:00.000Z");
    const user = subject({ failedLoginAttempts: MAX_FAILED_LOGIN_ATTEMPTS - 1 });

    await registerFailedLogin(user, now);

    expect(user.failedLoginAttempts).toBe(0);
    expect(user.loginLockedUntil).toEqual(
      new Date(now.getTime() + LOGIN_LOCKOUT_MS),
    );
  });

  it("rejects a locked account with a retry hint", () => {
    const now = new Date("2026-12-03T10:00:00.000Z");
    const user = subject({
      loginLockedUntil: new Date(now.getTime() + 60_000),
    });

    expect(() => assertLoginNotLocked(user, now)).toThrowError(
      expect.objectContaining({ statusCode: 429, retryAfterSeconds: 60 }),
    );
  });

  it("allows the account once the lockout window has passed", () => {
    const now = new Date("2026-12-03T10:00:00.000Z");
    const user = subject({
      loginLockedUntil: new Date(now.getTime() - 1_000),
    });

    expect(loginLockedUntil(user, now)).toBeNull();
    expect(() => assertLoginNotLocked(user, now)).not.toThrow();
  });

  it("clears the counters after a successful sign-in", async () => {
    const user = subject({
      failedLoginAttempts: 3,
      loginLockedUntil: new Date(),
    });

    await expect(clearFailedLogins(user)).resolves.toBe(true);
    expect(user.failedLoginAttempts).toBe(0);
    expect(user.loginLockedUntil).toBeNull();
  });
});
