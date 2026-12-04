import dotenv from "dotenv";

dotenv.config();

export const PORT = Number(process.env.PORT) || 2607;
export const NODE_ENV = process.env.NODE_ENV || "development";

/**
 * Logging. Console output is always on; file logging appends one JSON line per
 * entry to daily files under `LOG_DIR` and keeps `LOG_RETENTION_DAYS` of
 * history. Tests default to console-only so they never write into the repo.
 */
export const LOG_LEVEL = (
  process.env.LOG_LEVEL ||
  (NODE_ENV === "production" ? "info" : "debug")
).toLowerCase();
export const LOG_TO_FILE =
  (process.env.LOG_TO_FILE || (process.env.VITEST ? "false" : "true"))
    .toLowerCase() === "true";
export const LOG_DIR = process.env.LOG_DIR || "logs";
export const LOG_RETENTION_DAYS = Math.max(
  1,
  Number(process.env.LOG_RETENTION_DAYS || 14) || 14,
);
/** Requests slower than this are flagged with `slow: true` and logged as warnings. */
export const LOG_SLOW_REQUEST_MS = Math.max(
  0,
  Number(process.env.LOG_SLOW_REQUEST_MS || 2000) || 2000,
);
/**
 * Request bodies carry names, addresses and contact details. They are logged in
 * development for debugging and omitted in production unless explicitly enabled.
 */
export const LOG_REQUEST_BODY =
  (
    process.env.LOG_REQUEST_BODY ||
    (NODE_ENV === "production" ? "false" : "true")
  ).toLowerCase() === "true";

export const MONGO_URL = process.env.MONGO_URL || "";

/**
 * Values that have shipped in example files or previous versions. They are
 * public knowledge, so treating them as a valid secret would let anyone forge a
 * token. A production boot fails fast when one of these is in use.
 */
const EXAMPLE_SECRETS = new Set([
  "overlysecretsomething",
  "secret",
  "changeme",
  "change-me",
  "your-secret",
  "your_jwt_secret",
  "jwt_secret",
  "supersecret",
]);

const isUsableSecret = (value: string | undefined) =>
  Boolean(value && value.trim().length >= 16 && !EXAMPLE_SECRETS.has(value.trim().toLowerCase()));

function resolveSecret(name: string, fallback = "") {
  const value = process.env[name];
  const usable = isUsableSecret(value);

  if (usable) return value as string;

  if (NODE_ENV === "production") {
    throw new Error(
      `${name} must be set to a strong value (at least 16 characters) before running in production`,
    );
  }

  // Development and tests still need a working secret so the app boots, but the
  // value is never the predictable example string. Prefer the configured value
  // when it exists, otherwise a clearly-labelled development placeholder.
  if (value && value.trim()) {
    console.warn(
      `[env] ${name} is weak or a known example value; using it for ${NODE_ENV} only`,
    );
    return value;
  }

  console.warn(
    `[env] ${name} is not set; using an insecure development placeholder`,
  );

  return fallback || `dev-only-${name.toLowerCase()}-placeholder`;
}

export const JWT_SECRET = resolveSecret("JWT_SECRET");

/**
 * `HASH_SECRET` keys the HMAC used for hashed tokens and the PII encryption key
 * derivation. It must never be empty; in development it falls back to
 * `JWT_SECRET` so hashed tokens keep working on a fresh checkout.
 */
export const HASH_SECRET = resolveSecret("HASH_SECRET", JWT_SECRET);

/**
 * Optional dedicated key for field-level PII encryption. When unset, a key is
 * derived from `HASH_SECRET`; setting it allows key rotation independent of the
 * token hashing secret.
 */
export const PII_ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY || "";

export const JWT_ACCESS_EXPIRES_IN = (process.env.JWT_ACCESS_EXPIRES_IN ||
  "5m") as `${number}`;
export const JWT_REFRESH_EXPIRES_IN = (process.env.JWT_REFRESH_EXPIRES_IN ||
  "30d") as `${number}`;
export const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
export const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";

/**
 * Express `trust proxy` setting. Behind a load balancer the client IP must be
 * read from `X-Forwarded-For`, but trusting that header when the app is exposed
 * directly lets a caller spoof its IP. Unset means "do not trust", which is the
 * safe default; set `TRUST_PROXY=1` for a single proxy hop, `true` for a trusted
 * platform, or a comma-separated subnet list.
 */
export const TRUST_PROXY: boolean | number | string = (() => {
  const raw = (process.env.TRUST_PROXY || "").trim();
  if (!raw) return false;
  if (raw.toLowerCase() === "true") return true;
  if (raw.toLowerCase() === "false") return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
})();

/**
 * In-memory rate limiting is enabled by default in every environment except
 * tests, where the suites call controllers directly and expect no throttling.
 */
export const RATE_LIMIT_ENABLED =
  (process.env.RATE_LIMIT_ENABLED || (process.env.VITEST ? "false" : "true"))
    .toLowerCase() === "true";

export const SMTP_HOST = process.env.SMTP_HOST || "";
export const SMTP_PORT = Number(process.env.SMTP_PORT || 587);
export const SMTP_SECURE =
  (process.env.SMTP_SECURE || "false").toLowerCase() === "true";
export const SMTP_SERVICE = process.env.SMTP_SERVICE || "";
export const SMTP_USER = process.env.SMTP_USER || "";
export const SMTP_PASS = process.env.SMTP_PASS || "";
export const SMTP_FROM_NAME = process.env.SMTP_FROM_NAME || "Routiq";
export const SMTP_FROM_EMAIL = process.env.SMTP_FROM_EMAIL || "";

export const FRONTEND_URL =
  process.env.FRONTEND_URL || "http://localhost:3000";

export const ADMIN_URL =
  process.env.ADMIN_URL || "http://admin.localhost:3000";

/**
 * Vendor app origin. Every app serves its own auth routes, so vendor password
 * reset links must point at the vendor host rather than the marketplace.
 */
export const VENDOR_URL =
  process.env.VENDOR_URL || "http://vendor.localhost:3000";

export const CLOUDINARY_CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || "";
export const CLOUDINARY_API_KEY = process.env.CLOUDINARY_API_KEY || "";
export const CLOUDINARY_API_SECRET = process.env.CLOUDINARY_API_SECRET || "";
export const CLOUDINARY_FOLDER = process.env.CLOUDINARY_FOLDER || "routiq";

/**
 * Shipbubble is the external logistics provider. The key is only ever read by
 * the backend; the admin API returns provider statuses and errors, never these
 * credentials.
 */
export const SHIPBUBBLE_API_KEY = process.env.SHIPBUBBLE_API_KEY || "";
export const SHIPBUBBLE_BASE_URL =
  process.env.SHIPBUBBLE_BASE_URL || "https://api.shipbubble.com/v1";

/**
 * Shipbubble requires an email on every address-validation call. Address book
 * entries do not store one, so this contact address is used as the fallback.
 */
export const SHIPBUBBLE_CONTACT_EMAIL =
  process.env.SHIPBUBBLE_CONTACT_EMAIL || "support@routiq.ng";

/**
 * Optional fixed package category for rate lookups. When unset, the account's
 * category list is fetched and a sensible default is chosen, because Shipbubble
 * rejects the request when `category_id` is missing or unknown.
 */
export const SHIPBUBBLE_CATEGORY_ID = Number(
  process.env.SHIPBUBBLE_CATEGORY_ID || 0,
);

/**
 * Paystack is the payment provider used for customer checkout. Only the secret
 * key is required on the server; the public key may be exposed to the browser
 * for display purposes but the hosted checkout page is always used, so the
 * secret is never part of a response.
 *
 * Both key names are accepted because the existing environment file contains
 * the historical `PAYSTAK_PUBLIC_KEY` spelling.
 */
export const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || "";
export const PAYSTACK_PUBLIC_KEY =
  process.env.PAYSTACK_PUBLIC_KEY || process.env.PAYSTAK_PUBLIC_KEY || "";
export const PAYSTACK_BASE_URL =
  process.env.PAYSTACK_BASE_URL || "https://api.paystack.co";
export const PAYSTACK_WEBHOOK_SECRET =
  process.env.PAYSTACK_WEBHOOK_SECRET || PAYSTACK_SECRET_KEY;

/** Public marketplace origin used for payment callback redirects. */
export const MARKETPLACE_URL =
  process.env.MARKETPLACE_URL || "http://localhost:3000";

/**
 * Development-only escape hatch: when Shipbubble is configured but cannot quote
 * (outage, blocked account), fall back to the platform's configured delivery
 * fee so checkout and payment can still be exercised locally. It is ignored in
 * production because the real rate must come from the courier.
 */
export const DELIVERY_PLATFORM_FALLBACK =
  (process.env.DELIVERY_PLATFORM_FALLBACK || "false").toLowerCase() === "true";

/**
 * Shared secret for internal job endpoints (QStash schedules). When unset the
 * endpoints answer 503 rather than running unauthenticated.
 */
export const INTERNAL_JOB_SECRET = process.env.INTERNAL_JOB_SECRET || "";
