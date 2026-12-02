import fs from "node:fs";
import path from "node:path";
import util from "node:util";
import {
  LOG_DIR,
  LOG_LEVEL,
  LOG_RETENTION_DAYS,
  LOG_TO_FILE,
  NODE_ENV,
} from "@/config/env";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogMeta = Record<string, unknown>;

export interface Logger {
  debug(message: unknown, meta?: LogMeta): void;
  info(message: unknown, meta?: LogMeta): void;
  warn(message: unknown, meta?: LogMeta): void;
  error(message: unknown, meta?: LogMeta): void;
  child(bindings: LogMeta): Logger;
}

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const CONFIGURED_LEVEL = (
  Object.prototype.hasOwnProperty.call(LEVEL_WEIGHT, LOG_LEVEL)
    ? LOG_LEVEL
    : "info"
) as LogLevel;
const THRESHOLD = LEVEL_WEIGHT[CONFIGURED_LEVEL];

const MAX_STRING_LENGTH = 2_000;
const MAX_ARRAY_LENGTH = 25;
const MAX_OBJECT_KEYS = 40;
const MAX_DEPTH = 6;

/** Keys whose values must never reach the console or a log file. */
const SENSITIVE_KEYS = new Set([
  "password",
  "confirmpassword",
  "currentpassword",
  "newpassword",
  "oldpassword",
  "passcode",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authorization",
  "cookie",
  "setcookie",
  "secret",
  "clientsecret",
  "webhooksecret",
  "apikey",
  "api_key",
  "otp",
  "pin",
  "nin",
  "bvn",
  "accountnumber",
  "cardnumber",
  "cvv",
  "expirymonth",
  "expiryyear",
  "signature",
]);

const LEVEL_COLOURS: Record<LogLevel, string> = {
  debug: "\u001b[90m",
  info: "\u001b[36m",
  warn: "\u001b[33m",
  error: "\u001b[31m",
};
const RESET = "\u001b[0m";
const COLOURS_ENABLED = Boolean(process.stdout.isTTY) && NODE_ENV !== "production";

function serialisable(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (Buffer.isBuffer(value)) return `[buffer ${value.length} bytes]`;

  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH
      ? `${value.slice(0, MAX_STRING_LENGTH)}… [truncated ${value.length} chars]`
      : value;
  }

  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function") return "[function]";
  if (typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[depth limit]";
  if (seen.has(value)) return "[circular]";

  seen.add(value);

  // Mongo ObjectIds are class instances; expanding their internal buffer is
  // noise, so store their hex form instead.
  if (
    typeof (value as { toHexString?: unknown }).toHexString === "function"
  ) {
    return String(value);
  }

  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_LENGTH)
      .map((entry) => serialisable(entry, depth + 1, seen));
  }

  if (value instanceof Map) {
    return serialisable(Object.fromEntries(value), depth, seen);
  }

  if (value instanceof Set) {
    return serialisable([...value], depth, seen);
  }

  const output: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(
    value as Record<string, unknown>,
  ).slice(0, MAX_OBJECT_KEYS)) {
    output[key] = SENSITIVE_KEYS.has(key.toLowerCase())
      ? "[redacted]"
      : serialisable(entry, depth + 1, seen);
  }

  return output;
}

const FILE_DIR = path.isAbsolute(LOG_DIR)
  ? LOG_DIR
  : path.resolve(__dirname, "..", "..", LOG_DIR);

let fileLoggingEnabled = LOG_TO_FILE;
let lastCleanupDay = "";

function cleanupOldLogs(today: string) {
  const cutoff = Date.now() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  for (const name of fs.readdirSync(FILE_DIR)) {
    if (!/^(app|error)-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
    if (name.endsWith(`-${today}.log`)) continue;

    const file = path.join(FILE_DIR, name);

    try {
      if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
    } catch {
      // A file being written elsewhere is not worth failing a log call over.
    }
  }
}

function writeToFile(level: LogLevel, line: string, now: Date) {
  if (!fileLoggingEnabled) return;

  const day = now.toISOString().slice(0, 10);

  try {
    fs.mkdirSync(FILE_DIR, { recursive: true });
    fs.appendFileSync(
      path.join(FILE_DIR, `app-${day}.log`),
      `${line}\n`,
      "utf8",
    );

    if (level === "error") {
      fs.appendFileSync(
        path.join(FILE_DIR, `error-${day}.log`),
        `${line}\n`,
        "utf8",
      );
    }

    if (lastCleanupDay !== day) {
      lastCleanupDay = day;
      cleanupOldLogs(day);
    }
  } catch (error) {
    // Never let a disk problem break a request. Disable file logging after the
    // first failure so a full disk cannot turn into a log storm.
    fileLoggingEnabled = false;
    console.error(
      `[logger] file logging disabled: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function formatConsole(record: LogMeta, level: LogLevel, message: string) {
  if (NODE_ENV === "production") return JSON.stringify(record);

  const time = typeof record.time === "string" ? record.time.slice(11, 23) : "";
  const scope = typeof record.scope === "string" ? `[${record.scope}] ` : "";
  const details = Object.fromEntries(
    Object.entries(record).filter(
      ([key, value]) =>
        value !== undefined &&
        key !== "time" &&
        key !== "level" &&
        key !== "msg" &&
        key !== "pid" &&
        key !== "scope",
    ),
  );

  const label = level.toUpperCase().padEnd(5);
  const coloured = COLOURS_ENABLED
    ? `${LEVEL_COLOURS[level]}${label}${RESET}`
    : label;
  const meta = Object.keys(details).length
    ? ` ${util.inspect(details, {
        colors: COLOURS_ENABLED,
        depth: 5,
        breakLength: 140,
        compact: true,
        maxArrayLength: MAX_ARRAY_LENGTH,
      })}`
    : "";

  return `${time} ${coloured} ${scope}${message}${meta}`;
}

function normalise(message: unknown, meta: LogMeta) {
  if (message instanceof Error) {
    return {
      message: message.message || message.name,
      meta: { err: message, ...meta },
    };
  }

  return { message: String(message), meta };
}

function buildLogger(bindings: LogMeta): Logger {
  const emit = (level: LogLevel, message: unknown, meta: LogMeta = {}) => {
    if (LEVEL_WEIGHT[level] < THRESHOLD) return;

    const now = new Date();
    const normalised = normalise(message, meta);
    const combined = serialisable({
      ...bindings,
      ...normalised.meta,
    }) as LogMeta;
    const record: LogMeta = {
      ...combined,
      time: now.toISOString(),
      level,
      msg: normalised.message,
      pid: process.pid,
    };

    let line: string;

    try {
      line = JSON.stringify(record);
    } catch {
      line = JSON.stringify({
        time: now.toISOString(),
        level,
        msg: normalised.message,
        pid: process.pid,
        logError: "unserialisable log metadata",
      });
    }

    writeToFile(level, line, now);

    const output = formatConsole(record, level, normalised.message);

    if (level === "error") console.error(output);
    else if (level === "warn") console.warn(output);
    else console.log(output);
  };

  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
    child: (extra) => buildLogger({ ...bindings, ...extra }),
  };
}

/**
 * Redacts sensitive keys and bounds the shape of a value before it is attached
 * to a log entry. Exposed so middleware can redact before truncating a payload
 * preview (truncating first could cut through a redaction marker).
 */
export function redactForLog(value: unknown): unknown {
  return serialisable(value);
}

/**
 * Root logger. Import this in code that has no natural scope, or use
 * `createLogger("scope")` to tag every entry from a module.
 */
export const logger = buildLogger({});

export function createLogger(scope: string, bindings: LogMeta = {}): Logger {
  return logger.child({ scope, ...bindings });
}
