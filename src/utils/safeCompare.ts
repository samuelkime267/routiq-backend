import crypto from "node:crypto";

/**
 * Constant-time string comparison for secrets.
 *
 * `===` short-circuits at the first differing byte, which leaks the shared
 * prefix through timing. Comparing fixed-length buffers avoids that.
 */
export function timingSafeEqualString(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (!provided || !expected) return false;

  const providedBuffer = Buffer.from(provided, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");

  if (providedBuffer.length !== expectedBuffer.length) {
    // Still perform one comparison so the failure path costs roughly the same.
    crypto.timingSafeEqual(providedBuffer, providedBuffer);
    return false;
  }

  return crypto.timingSafeEqual(providedBuffer, expectedBuffer);
}
