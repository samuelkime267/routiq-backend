import crypto from "node:crypto";
import { NextFunction, Request, Response } from "express";
import { LOG_REQUEST_BODY, LOG_SLOW_REQUEST_MS } from "@/config/env";
import { logger, redactForLog } from "@/lib/logger";

const httpLogger = logger.child({ scope: "http" });
const MAX_PAYLOAD_LENGTH = 4_000;

/**
 * Request bodies and queries are redacted before they are shortened, so a
 * truncation can never cut a `[redacted]` marker and leak the value behind it.
 */
function payloadPreview(value: unknown) {
  if (value === null || value === undefined) return undefined;

  try {
    const redacted = redactForLog(value);
    const serialised = JSON.stringify(redacted);

    if (!serialised || serialised === "{}") return undefined;
    if (serialised.length <= MAX_PAYLOAD_LENGTH) return redacted;

    return `${serialised.slice(0, MAX_PAYLOAD_LENGTH)}… [truncated ${serialised.length} chars]`;
  } catch {
    return "[unserialisable]";
  }
}

export { payloadPreview };

export function clientIp(req: Request) {
  // Express resolves `req.ip` through the configured `trust proxy` setting, so
  // `X-Forwarded-For` is only honoured when the deployment explicitly trusts a
  // proxy. Reading the header directly here would let any client spoof its IP
  // and poison logs or bypass IP-based limits.
  return req.ip || "unknown";
}

function requestIdFor(req: Request) {
  const header = req.headers?.["x-request-id"];

  if (typeof header === "string") {
    const trimmed = header.trim();

    // Reuse an upstream id (proxy, load balancer, frontend retry) when it is
    // safe to echo, so one request can be followed across services.
    if (trimmed && trimmed.length <= 100 && /^[\w.:-]+$/.test(trimmed)) {
      return trimmed;
    }
  }

  return crypto.randomUUID();
}

function userContext(req: Request) {
  const user = (
    req as Request & { user?: { _id?: unknown; role?: string } }
  ).user;

  return {
    userId: user?._id?.toString?.(),
    userRole: user?.role,
  };
}

/**
 * Structured access log: one entry per request with the request id, status,
 * duration, caller and a redacted body/query preview. Slow requests are raised
 * to `warn` so they stand out in the log file.
 */
export function requestLogger(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const requestId = requestIdFor(req);
  const startedAt = process.hrtime.bigint();
  const path = req.originalUrl || req.url;
  const log = httpLogger.child({ requestId });

  res.setHeader("X-Request-Id", requestId);
  (req as Request & { requestId?: string }).requestId = requestId;

  const context = () => ({
    method: req.method,
    path,
    ip: clientIp(req),
    userAgent: req.headers["user-agent"],
    ...userContext(req),
  });

  let finished = false;

  res.on("finish", () => {
    finished = true;

    const durationMs =
      Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const rounded = Math.round(durationMs * 10) / 10;
    const status = res.statusCode;
    const slow = LOG_SLOW_REQUEST_MS > 0 && durationMs >= LOG_SLOW_REQUEST_MS;
    const message = `${req.method} ${path} ${status} ${rounded}ms`;
    const meta = {
      ...context(),
      status,
      durationMs: rounded,
      contentLength: res.getHeader("content-length") ?? undefined,
      query:
        Object.keys(req.query).length > 0
          ? payloadPreview(req.query)
          : undefined,
      payload:
        LOG_REQUEST_BODY &&
        req.method !== "GET" &&
        req.method !== "HEAD"
          ? payloadPreview(req.body)
          : undefined,
      slow: slow || undefined,
    };

    if (status >= 500) {
      log.error(message, meta);
    } else if (status >= 400 || slow) {
      log.warn(message, meta);
    } else if (req.method === "OPTIONS") {
      log.debug(message, meta);
    } else {
      log.info(message, meta);
    }
  });

  res.on("close", () => {
    if (finished || res.writableEnded) return;

    const durationMs =
      Number(process.hrtime.bigint() - startedAt) / 1_000_000;

    log.warn(
      `${req.method} ${path} aborted after ${Math.round(durationMs)}ms`,
      {
        ...context(),
        status: res.statusCode,
        durationMs: Math.round(durationMs * 10) / 10,
        aborted: true,
      },
    );
  });

  next();
}
