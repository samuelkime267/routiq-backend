import { describe, expect, it } from "vitest";
import {
  decryptPii,
  encryptPii,
  isEncryptedPii,
  maskPii,
} from "@/lib/crypto/fieldEncryption";

describe("field encryption", () => {
  it("seals a value so the plaintext never appears in the stored form", () => {
    const sealed = encryptPii("12345678901");

    expect(sealed).not.toBeNull();
    expect(isEncryptedPii(sealed)).toBe(true);
    expect(sealed).not.toContain("12345678901");
    expect(decryptPii(sealed)).toBe("12345678901");
  });

  it("uses a fresh IV for every value", () => {
    const first = encryptPii("same-value");
    const second = encryptPii("same-value");

    expect(first).not.toBe(second);
    expect(decryptPii(first)).toBe("same-value");
    expect(decryptPii(second)).toBe("same-value");
  });

  it("is idempotent so a re-saved document is not double encrypted", () => {
    const sealed = encryptPii("NIN-123");

    expect(encryptPii(sealed)).toBe(sealed);
  });

  it("returns null for empty values", () => {
    expect(encryptPii(null)).toBeNull();
    expect(encryptPii(undefined)).toBeNull();
    expect(encryptPii("   ")).toBeNull();
  });

  it("returns legacy plaintext unchanged", () => {
    expect(decryptPii("plain-legacy-value")).toBe("plain-legacy-value");
  });

  it("fails closed when the ciphertext has been tampered with", () => {
    const sealed = encryptPii("sensitive") as string;
    const parts = sealed.split(":");
    // Flip the last character of the ciphertext payload.
    const payload = parts[4];
    const tampered = [
      ...parts.slice(0, 4),
      payload.slice(0, -1) + (payload.endsWith("A") ? "B" : "A"),
    ].join(":");

    expect(decryptPii(tampered)).toBeNull();
  });

  it("masks all but the last four characters", () => {
    expect(maskPii("12345678901")).toBe("•••••••8901");
    expect(maskPii(encryptPii("12345678901"))).toBe("•••••••8901");
  });

  it("masks short values completely", () => {
    expect(maskPii("1234")).toBe("••••");
  });
});
