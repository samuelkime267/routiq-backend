import crypto from "node:crypto";
import { HASH_SECRET, PII_ENCRYPTION_KEY } from "@/config/env";

/**
 * Field-level encryption for personally identifiable information (PII) stored
 * in MongoDB.
 *
 * Values are sealed with AES-256-GCM, which authenticates the ciphertext so a
 * tampered record fails to decrypt instead of returning attacker-controlled
 * data. The stored form is a self-describing string:
 *
 *   enc:v1:<iv base64>:<auth tag base64>:<ciphertext base64>
 *
 * The prefix lets the schema getters recognise already-encrypted values (so a
 * document can be re-saved without double encryption) and lets legacy plaintext
 * records keep working until they are next written.
 */

const PREFIX = "enc:v1:";
const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

let cachedKey: Buffer | null = null;

function encryptionKey(): Buffer {
  if (cachedKey) return cachedKey;

  const material = PII_ENCRYPTION_KEY || HASH_SECRET;
  // Stretch the configured secret into a 32-byte key. A fixed salt is
  // acceptable here because the input is a high-entropy application secret, not
  // a user password.
  cachedKey = crypto
    .createHash("sha256")
    .update(`routiq-pii:${material}`)
    .digest();

  return cachedKey;
}

export function isEncryptedPii(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(PREFIX);
}

export function encryptPii(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;

  const plaintext = String(value).trim();
  if (!plaintext) return null;

  // Idempotent: never seal an already-sealed value twice.
  if (isEncryptedPii(plaintext)) return plaintext;

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, encryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptPii(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;

  const stored = String(value);

  // Legacy plaintext rows are returned untouched until they are rewritten.
  if (!isEncryptedPii(stored)) return stored;

  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) return null;

  const [ivB64, tagB64, ciphertextB64] = parts;

  try {
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      encryptionKey(),
      Buffer.from(ivB64, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));

    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ciphertextB64, "base64")),
      decipher.final(),
    ]);

    return plaintext.toString("utf8");
  } catch {
    // A failed authentication tag means the record was tampered with or the key
    // changed. Never leak ciphertext as if it were the value.
    return null;
  }
}

/**
 * Mongoose setter. Trims before encrypting because encrypted strings must not be
 * passed through the schema's own `trim` setter.
 */
export function encryptPiiSetter(value: string | null | undefined) {
  return encryptPii(value);
}

/**
 * Mongoose getter. Documents always expose the plaintext value in application
 * code; masking for API responses is a separate, explicit step so that
 * controllers can decide based on the caller's permissions.
 */
export function decryptPiiGetter(value: string | null | undefined) {
  return decryptPii(value);
}

/**
 * Mask a sensitive identifier for display. Keeps only the last `visible`
 * characters so support staff can confirm a value without reading it in full.
 */
export function maskPii(
  value: string | null | undefined,
  visible = 4,
): string | null {
  const plaintext = decryptPii(value);
  if (!plaintext) return null;

  const characters = Array.from(plaintext);
  if (characters.length <= visible) {
    return "•".repeat(characters.length);
  }

  return `${"•".repeat(characters.length - visible)}${characters
    .slice(-visible)
    .join("")}`;
}

/** Test hook: drop the derived key after changing the environment. */
export function resetFieldEncryptionKeyCache() {
  cachedKey = null;
}
