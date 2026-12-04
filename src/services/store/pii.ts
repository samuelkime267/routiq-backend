import { hasPermission } from "@/config/permissions";
import { maskPii } from "@/lib/crypto/fieldEncryption";
import { isActiveAdmin } from "@/utils/adminAccess";
import type { AdminSubject } from "@/utils/adminAccess";

/**
 * Reading the raw representative identity or settlement account requires
 * `stores.manage`. Administrators with only `stores.view` see masked values, and
 * the reveal is audited by the controller.
 */
export function canRevealStorePii(
  user: AdminSubject | undefined | null,
): boolean {
  if (!user || !isActiveAdmin(user)) return false;

  return hasPermission(user, "stores.manage");
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;

  const candidate = value as { toObject?: () => Record<string, unknown> };
  if (typeof candidate.toObject === "function") {
    return candidate.toObject();
  }

  return value as Record<string, unknown>;
}

/** Returns a plain object with the PII fields masked for display. */
export function maskStorePii<T>(store: T): T {
  const plain = asPlainObject(store);
  if (!plain) return store;

  const representative = plain.representative as
    | Record<string, unknown>
    | undefined;
  if (representative) {
    representative.idNumber = maskPii(representative.idNumber as string);
    representative.nin = maskPii(representative.nin as string);
  }

  const settlement = plain.settlementAccount as
    | Record<string, unknown>
    | undefined;
  if (settlement) {
    settlement.accountNumber = maskPii(
      settlement.accountNumber as string,
    );
  }

  return plain as T;
}
