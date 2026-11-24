import Escrow, { type EscrowDocument } from "@/models/escrow.model";
import { recordAudit, type AuditActor, type AuditRequestMeta } from "@/lib/audit";
import type { EscrowOrderRef } from "./release";

export type EscrowRefundBlock =
  | "not_found"
  | "already_refunded"
  | "nothing_to_refund";

export interface EscrowRefundOutcome {
  refunded: boolean;
  reason: "refunded" | EscrowRefundBlock;
  escrow?: EscrowDocument;
  amount?: number;
}

/**
 * Moves a held (or already released) escrow to `refunded` and records the
 * amount returned to the customer.
 *
 * Safe to call twice: once the escrow is `refunded`, or nothing remains to
 * refund, the call is a no-op instead of an error. That keeps cancellation,
 * rejection and webhook retries from fighting each other. A released escrow is
 * still refunded because a dispute can be upheld after the money moved; the
 * vendor ledger then shows the lower released total.
 */
export async function refundEscrowForOrder(
  orderId: EscrowOrderRef,
  options: {
    amount?: number;
    reason?: string | null;
    actor?: AuditActor | null;
    request?: AuditRequestMeta;
    now?: Date;
  } = {},
): Promise<EscrowRefundOutcome> {
  const escrow = await Escrow.findOne({ order: orderId });
  if (!escrow) return { refunded: false, reason: "not_found" };

  const remaining = Math.max(
    0,
    Number(escrow.amountHeld ?? 0) - Number(escrow.amountRefunded ?? 0),
  );

  if (escrow.status === "refunded") {
    return { refunded: false, reason: "already_refunded", escrow };
  }

  if (remaining <= 0) {
    return { refunded: false, reason: "nothing_to_refund", escrow };
  }

  const requested =
    options.amount === undefined ? remaining : Math.floor(options.amount);
  const amount = Math.min(Math.max(requested, 0), remaining);

  if (amount <= 0) {
    return { refunded: false, reason: "nothing_to_refund", escrow };
  }

  const now = options.now ?? new Date();
  const updated = await Escrow.findOneAndUpdate(
    { _id: escrow._id, status: { $in: ["held", "released"] } },
    {
      $set: {
        status: "refunded",
        amountRefunded: Math.min(
          Number(escrow.amountHeld ?? 0),
          Number(escrow.amountRefunded ?? 0) + amount,
        ),
        refundedAt: now,
        releaseDueAt: null,
      },
    },
    { new: true },
  );

  if (!updated) {
    return { refunded: false, reason: "already_refunded", escrow };
  }

  if (options.actor) {
    await recordAudit({
      actor: options.actor,
      action: "escrow.refunded",
      entityType: "escrow",
      entityId: updated._id,
      entityLabel: String(updated.order),
      previousState: {
        status: escrow.status,
        amountRefunded: escrow.amountRefunded,
      },
      newState: {
        status: "refunded",
        amountRefunded: updated.amountRefunded,
        refundedAt: updated.refundedAt,
      },
      reason: options.reason ?? null,
      metadata: { orderId: String(updated.order), amount },
      request: options.request,
    });
  }

  return { refunded: true, reason: "refunded", escrow: updated, amount };
}
