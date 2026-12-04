import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

// The limiter is disabled under Vitest by default so controller suites are not
// throttled. This suite opts back in to exercise the middleware itself.
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return { ...actual, RATE_LIMIT_ENABLED: true };
});

import {
  createRateLimiter,
  resetRateLimits,
} from "@/middleware/rateLimit.middleware";

const request = (ip = "203.0.113.7") =>
  ({ ip, headers: {} }) as unknown as Request;

const response = () => {
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    setHeader: vi.fn((name: string, value: string) => {
      res.headers[name] = value;
      return res;
    }),
    status: vi.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: vi.fn(() => res),
  };

  return res as unknown as Response & typeof res;
};

describe("rate limiter", () => {
  beforeEach(() => {
    resetRateLimits();
  });

  it("allows requests up to the limit and rejects the next one", () => {
    const limiter = createRateLimiter({
      name: "test-bucket",
      windowMs: 60_000,
      max: 2,
    });
    const next = vi.fn() as NextFunction;

    limiter(request(), response(), next);
    limiter(request(), response(), next);
    expect(next).toHaveBeenCalledTimes(2);

    const blocked = response();
    limiter(request(), blocked, next);

    expect(next).toHaveBeenCalledTimes(2);
    expect(blocked.status).toHaveBeenCalledWith(429);
    expect(blocked.headers["Retry-After"]).toBeDefined();
    expect(blocked.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false }),
    );
  });

  it("counts each address separately", () => {
    const limiter = createRateLimiter({
      name: "per-address",
      windowMs: 60_000,
      max: 1,
    });
    const next = vi.fn() as NextFunction;

    limiter(request("203.0.113.7"), response(), next);
    limiter(request("198.51.100.9"), response(), next);

    expect(next).toHaveBeenCalledTimes(2);
  });

  it("supports a custom key such as an account id", () => {
    const limiter = createRateLimiter({
      name: "per-account",
      windowMs: 60_000,
      max: 1,
      key: (req) => (req as Request & { account?: string }).account,
    });
    const next = vi.fn() as NextFunction;

    const first = { ...request(), account: "user-1" } as unknown as Request;
    const second = { ...request(), account: "user-2" } as unknown as Request;

    limiter(first, response(), next);
    limiter(second, response(), next);

    expect(next).toHaveBeenCalledTimes(2);
  });
});
