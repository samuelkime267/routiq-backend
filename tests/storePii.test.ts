import { describe, expect, it } from "vitest";
import { encryptPii } from "@/lib/crypto/fieldEncryption";
import { canRevealStorePii, maskStorePii } from "@/services/store/pii";

const store = () => ({
  name: "Lagos Market",
  representative: {
    fullName: "Ada Obi",
    idNumber: encryptPii("12345678901"),
    nin: encryptPii("98765432109"),
  },
  settlementAccount: {
    bankName: "Example Bank",
    accountNumber: encryptPii("0123456789"),
  },
});

const admin = (overrides: Record<string, unknown> = {}) => ({
  role: "admin",
  status: "active",
  adminRole: "SUPPORT_ADMIN",
  adminStatus: "ACTIVE",
  permissionGrants: [],
  permissionRevocations: [],
  ...overrides,
});

describe("store PII protection", () => {
  it("masks identity and payout fields for a viewer without stores.manage", () => {
    const masked = maskStorePii(store());

    expect(masked.representative.idNumber).toBe("•••••••8901");
    expect(masked.representative.nin).toBe("•••••••2109");
    expect(masked.settlementAccount.accountNumber).toBe("••••••6789");
    // Non-sensitive fields are untouched.
    expect(masked.representative.fullName).toBe("Ada Obi");
    expect(masked.settlementAccount.bankName).toBe("Example Bank");
  });

  it("only reveals PII to an active admin holding stores.manage", () => {
    expect(canRevealStorePii(admin())).toBe(false);
    expect(
      canRevealStorePii(
        admin({ adminRole: "SUPER_ADMIN", permissionGrants: ["stores.manage"] }),
      ),
    ).toBe(true);
  });

  it("never reveals PII to a suspended administrator", () => {
    expect(
      canRevealStorePii(
        admin({
          adminRole: "SUPER_ADMIN",
          adminStatus: "SUSPENDED",
          permissionGrants: ["stores.manage"],
        }),
      ),
    ).toBe(false);
  });

  it("never reveals PII to a non-admin", () => {
    expect(
      canRevealStorePii({ role: "vendor", status: "active" }),
    ).toBe(false);
    expect(canRevealStorePii(null)).toBe(false);
  });
});
