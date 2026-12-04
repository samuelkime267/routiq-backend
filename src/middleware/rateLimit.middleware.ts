import type { NextFunction, Request, Response } from "express";
import { RATE_LIMIT_ENABLED } from "@/config/env";
import { clientIp } from "./requestLogger.middleware";

/**
 * Zero-dependency fixed-window rate limiter.
 *
 * State is held in process memory, which is sufficient for a single instance
 * and still raises the cost of brute-force and abuse. A multi-instance
 * deployment should back this with a shared store (for example Redis); the
 * middleware interface would stay the same.
 */

interface RateLimitOptions {
  /** Stable name used to separate the counters of different routes. */
  name: string;
  windowMs: number;
  max: number;
  /** Defaults to the caller's IP. Use it to key by account where available. */
  key?: (req: Request) => string | null | undefined;
  /** When true, a successful response does not count against the window. */
  skipSuccessful?: boolean;
}

interface Counter {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 20_000;
const counters = new Map<string, Map<string, Counter>>();

function counterFor(name: string) {
  let bucket = counters.get(name);
  if (!bucket) {
    bucket = new Map();
    counters.set(name, bucket);
  }
  return bucket;
}

function prune(bucket: Map<string, Counter>, now: number) {
  for (const [key, counter] of bucket) {
    if (counter.resetAt <= now) bucket.delete(key);
  }

  // A flood of unique keys must not grow memory without bound. Dropping the
  // whole bucket is safe: it only forgets recent counts.
  if (bucket.size > MAX_TRACKED_KEYS) bucket.clear();
}

export function createRateLimiter(options: RateLimitOptions) {
  const bucket = counterFor(options.name);
  let callsSincePrune = 0;

  return function rateLimiter(
    req: Request,
    res: Response,
    next: NextFunction,
  ) {
    if (!RATE_LIMIT_ENABLED) return next();

    const now = Date.now();

    callsSincePrune += 1;
    if (callsSincePrune >= 500) {
      callsSincePrune = 0;
      prune(bucket, now);
    }

    const key = options.key?.(req) || clientIp(req) || "unknown";
    let counter = bucket.get(key);

    if (!counter || counter.resetAt <= now) {
      counter = { count: 0, resetAt: now + options.windowMs };
      bucket.set(key, counter);
    }

    counter.count += 1;

    if (counter.count > options.max) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((counter.resetAt - now) / 1000),
      );

      res.setHeader("Retry-After", String(retryAfterSeconds));

      return res.status(429).json({
        success: false,
        message: "Too many requests. Please slow down and try again later.",
        retryAfterSeconds,
      });
    }

    if (options.skipSuccessful) {
      res.on("finish", () => {
        if (res.statusCode < 400) {
          counter!.count = Math.max(0, counter!.count - 1);
        }
      });
    }

    next();
  };
}

const minutes = (value: number) => value * 60 * 1000;

/** Broad per-IP ceiling applied to every request. */
export const globalRateLimiter = createRateLimiter({
  name: "global",
  windowMs: minutes(1),
  max: 300,
});

/** Credential endpoints. These count every attempt, successful or not. */
export const loginRateLimiter = createRateLimiter({
  name: "login",
  windowMs: minutes(15),
  max: 10,
});

export const registerRateLimiter = createRateLimiter({
  name: "register",
  windowMs: minutes(60),
  max: 5,
});

export const forgotPasswordRateLimiter = createRateLimiter({
  name: "forgot-password",
  windowMs: minutes(15),
  max: 5,
});

export const refreshRateLimiter = createRateLimiter({
  name: "refresh",
  windowMs: minutes(15),
  max: 60,
});

/** Keyed by account so one user cannot exhaust another user's OTP budget. */
export const otpRateLimiter = createRateLimiter({
  name: "otp",
  windowMs: minutes(15),
  max: 5,
  key: (req) => {
    const user = (req as Request & { user?: { _id?: unknown } }).user;
    return user?._id ? `user:${String(user._id)}` : null;
  },
});

/** Provider callbacks arrive in bursts; keep a generous ceiling. */
export const webhookRateLimiter = createRateLimiter({
  name: "webhook",
  windowMs: minutes(1),
  max: 600,
});

/** Keyed by account: uploads are expensive and authenticated. */
export const uploadRateLimiter = createRateLimiter({
  name: "upload",
  windowMs: minutes(60),
  max: 30,
  key: (req) => {
    const user = (req as Request & { user?: { _id?: unknown } }).user;
    return user?._id ? `user:${String(user._id)}` : null;
  },
});

/** Test hook: clear every counter between suites. */
export function resetRateLimits() {
  counters.clear();
}
