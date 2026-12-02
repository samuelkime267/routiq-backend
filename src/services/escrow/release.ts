import mongoose from "mongoose";
import Dispute, {
  UNRESOLVED_DISPUTE_STATUSES,
} from "@/models/dispute.model";
import Escrow, { type EscrowDocument } from "@/models/escrow.model";
import Order from "@/models/order.model";
import { recordAudit, type AuditActor, type AuditRequestMeta } from "@/lib/audit";
import { notifyVendor } from "@/services/notifications/notify";
import { createError } from "@/utils";
import { createLogger } from "@/lib/logger";

const log = createLogger("escrow");

/**
 * Customers get two days after delivery to inspect the goods and open a
 * dispute. Once the window closes without an unresolved dispute the vendor's
 * proceeds become payable.
 */
export const ESCROW_INSPECTION_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

/** Upper bound on the rows a single sweep may process. */
export const ESCROW_SWEEP_BATCH_LIMIT = 200;

/** Lazy sweeps run at most once per minute per process. */
const SWEEP_THROTTLE_MS = 60 * 1000;

export type EscrowReleaseBlock =
  | "not_held"
  | "no_order"
  | "not_delivered"
  | "missing_delivery_time"
  | "window_open"
  | "open_dispute";

export type EscrowOrderRef = string | mongoose.Types.ObjectId;

export interface EscrowReleaseCheck {
  releasable: boolean;
  dueAt: Date | null;
  blockedBy: EscrowReleaseBlock | null;
}

export interface EscrowReleaseOutcome {
  released: boolean;
  reason: "released" | EscrowReleaseBlock;
  escrow?: EscrowDocument;
}

export function escrowReleaseDueAt(
  deliveredAt: Date | string | null | undefined,
): Date | null {
  if (!deliveredAt) return null;

  const delivered = new Date(deliveredAt);
  if (Number.isNaN(delivered.getTime())) return null;

  return new Date(delivered.getTime() + ESCROW_INSPECTION_WINDOW_MS);
}

/**
 * Pure decision used by both the sweep and the admin/manual release path.
 *
 * `force` only skips the delivery and inspection-timer checks. An unresolved
 * dispute always blocks release, because settling a dispute is an explicit
 * administrative decision rather than a side effect of releasing money.
 */
export function checkEscrowRelease(input: {
  escrow: { status: string; releasedAt?: Date | string | null };
  order?: { status: string; deliveredAt?: Date | string | null } | null;
  hasOpenDispute: boolean;
  now?: Date;
  force?: boolean;
}): EscrowReleaseCheck {
  const now = input.now ?? new Date();

  if (input.escrow.status !== "held") {
    return { releasable: false, dueAt: null, blockedBy: "not_held" };
  }

  if (!input.order) {
    return { releasable: false, dueAt: null, blockedBy: "no_order" };
  }

  const dueAt = escrowReleaseDueAt(input.order.deliveredAt);

  if (input.hasOpenDispute) {
    return { releasable: false, dueAt, blockedBy: "open_dispute" };
  }

  if (input.force) {
    return { releasable: true, dueAt, blockedBy: null };
  }

  if (input.order.status !== "delivered") {
    return { releasable: false, dueAt, blockedBy: "not_delivered" };
  }

  if (!dueAt) {
    return { releasable: false, dueAt, blockedBy: "missing_delivery_time" };
  }

  if (dueAt.getTime() > now.getTime()) {
    return { releasable: false, dueAt, blockedBy: "window_open" };
  }

  return { releasable: true, dueAt, blockedBy: null };
}

const RELEASE_BLOCK_MESSAGES: Record<EscrowReleaseBlock, string> = {
  not_held: "This escrow is no longer held and cannot be released.",
  no_order: "The order linked to this escrow no longer exists.",
  not_delivered: "The order has not been delivered yet.",
  missing_delivery_time: "The order has no delivery timestamp to measure from.",
  window_open: "The customer inspection window has not closed yet.",
  open_dispute: "An unresolved dispute is locking this escrow.",
};

/**
 * Records the release deadline when an order is delivered. Idempotent: an
 * existing deadline is never moved by a later delivery event.
 */
export async function scheduleEscrowRelease(
  orderId: EscrowOrderRef,
  deliveredAt: Date | string | null | undefined,
): Promise<Date | null> {
  const dueAt = escrowReleaseDueAt(deliveredAt);
  if (!dueAt) return null;

  await Escrow.updateOne(
    { order: orderId, status: "held", releaseDueAt: null },
    { $set: { releaseDueAt: dueAt } },
  );

  return dueAt;
}

async function orderHasOpenDispute(orderId: EscrowOrderRef): Promise<boolean> {
  const count = await Dispute.countDocuments({
    order: orderId,
    status: { $in: [...UNRESOLVED_DISPUTE_STATUSES] },
  });

  return count > 0;
}

/**
 * Releases a single escrow. The status guard makes the update idempotent even
 * when the lazy sweep and a customer/admin action race.
 */
export async function releaseEscrowForOrder(
  orderId: EscrowOrderRef,
  options: {
    now?: Date;
    reason?: string | null;
    actor?: AuditActor | null;
    request?: AuditRequestMeta;
    force?: boolean;
    notify?: boolean;
  } = {},
): Promise<EscrowReleaseOutcome> {
  const escrow = await Escrow.findOne({ order: orderId });
  if (!escrow) return { released: false, reason: "not_held" };

  const [order, hasOpenDispute] = await Promise.all([
    Order.findById(escrow.order).select("status deliveredAt orderNumber").lean(),
    orderHasOpenDispute(escrow.order),
  ]);

  const check = checkEscrowRelease({
    escrow,
    order: order as { status: string; deliveredAt?: Date | null } | null,
    hasOpenDispute,
    now: options.now ?? new Date(),
    force: options.force,
  });

  if (!check.releasable) {
    return { released: false, reason: check.blockedBy ?? "not_held" };
  }

  const now = options.now ?? new Date();
  const updated = await Escrow.findOneAndUpdate(
    { _id: escrow._id, status: "held" },
    {
      $set: {
        status: "released",
        amountReleased: Math.max(
          0,
          Number(escrow.amountHeld ?? 0) - Number(escrow.amountRefunded ?? 0),
        ),
        releaseDueAt: escrow.releaseDueAt ?? check.dueAt,
        releasedAt: now,
      },
    },
    { new: true },
  );

  if (!updated) return { released: false, reason: "not_held" };

  if (options.notify !== false) {
    await notifyVendor({
      recipient: updated.vendor,
      type: "escrow_released",
      title: "Escrow released",
      message: `Funds for order ${order?.orderNumber ?? String(updated.order)} are now available to withdraw.`,
      href: "/finance",
      metadata: {
        escrowId: String(updated._id),
        orderId: String(updated.order),
        amount: updated.amountReleased,
      },
    });
  }

  if (options.actor) {
    await recordAudit({
      actor: options.actor,
      action: "escrow.released",
      entityType: "escrow",
      entityId: updated._id,
      entityLabel: order?.orderNumber ?? String(updated.order),
      previousState: {
        status: "held",
        amountReleased: 0,
      },
      newState: {
        status: "released",
        amountReleased: updated.amountReleased,
        releasedAt: updated.releasedAt,
      },
      reason: options.reason ?? null,
      metadata: {
        orderId: String(updated.order),
        forced: Boolean(options.force),
      },
      request: options.request,
    });
  }

  return { released: true, reason: "released", escrow: updated };
}

export interface EscrowSweepResult {
  scanned: number;
  released: number;
  skipped: Record<EscrowReleaseBlock, number>;
}

/**
 * Releases every escrow whose inspection window has closed.
 *
 * Escrows with an unresolved dispute are skipped. There is deliberately no
 * automatic outcome for a dispute: silence must not move money (see Q19).
 */
export async function sweepEscrowReleases(
  options: { now?: Date; limit?: number } = {},
): Promise<EscrowSweepResult> {
  const now = options.now ?? new Date();
  const limit = Math.min(
    Math.max(1, options.limit ?? ESCROW_SWEEP_BATCH_LIMIT),
    500,
  );

  const candidates = await Escrow.find({
    status: "held",
    $or: [{ releaseDueAt: { $lte: now } }, { releaseDueAt: null }],
  })
    .sort({ heldAt: 1, _id: 1 })
    .limit(limit)
    .lean();

  const result: EscrowSweepResult = {
    scanned: candidates.length,
    released: 0,
    skipped: {
      not_held: 0,
      no_order: 0,
      not_delivered: 0,
      missing_delivery_time: 0,
      window_open: 0,
      open_dispute: 0,
    },
  };

  if (candidates.length === 0) return result;

  const orderIds = candidates.map((escrow) => escrow.order);

  const [orders, disputedOrderIds] = await Promise.all([
    Order.find({ _id: { $in: orderIds } })
      .select("status deliveredAt orderNumber")
      .lean(),
    Dispute.distinct("order", {
      order: { $in: orderIds },
      status: { $in: [...UNRESOLVED_DISPUTE_STATUSES] },
    }),
  ]);

  const orderMap = new Map(orders.map((order) => [String(order._id), order]));
  const disputed = new Set(disputedOrderIds.map((id) => String(id)));

  for (const escrow of candidates) {
    const order = orderMap.get(String(escrow.order)) ?? null;
    const check = checkEscrowRelease({
      escrow,
      order,
      hasOpenDispute: disputed.has(String(escrow.order)),
      now,
    });

    if (!check.releasable) {
      if (check.blockedBy) result.skipped[check.blockedBy] += 1;
      continue;
    }

    const amountReleased = Math.max(
      0,
      Number(escrow.amountHeld ?? 0) - Number(escrow.amountRefunded ?? 0),
    );

    const updated = await Escrow.findOneAndUpdate(
      { _id: escrow._id, status: "held" },
      {
        $set: {
          status: "released",
          amountReleased,
          releaseDueAt: escrow.releaseDueAt ?? check.dueAt,
          releasedAt: now,
        },
      },
      { new: true },
    );

    if (!updated) {
      result.skipped.not_held += 1;
      continue;
    }

    result.released += 1;

    await notifyVendor({
      recipient: updated.vendor,
      type: "escrow_released",
      title: "Escrow released",
      message: `Funds for order ${order?.orderNumber ?? String(updated.order)} are now available to withdraw.`,
      href: "/finance",
      metadata: {
        escrowId: String(updated._id),
        orderId: String(updated.order),
        amount: updated.amountReleased,
      },
    });
  }

  return result;
}

let lastSweepAt = 0;

/**
 * Lazy sweep used by read endpoints so balances are correct even when the
 * scheduler is unreachable. Throttled per process and never throws: a sweep
 * failure must not break the read that triggered it.
 */
export async function maybeSweepEscrowReleases(
  now: Date = new Date(),
): Promise<EscrowSweepResult | null> {
  if (now.getTime() - lastSweepAt < SWEEP_THROTTLE_MS) return null;

  lastSweepAt = now.getTime();

  try {
    return await sweepEscrowReleases({ now });
  } catch (error) {
    log.error("Escrow release sweep failed", { err: error });
    return null;
  }
}

/** Test hook: resets the lazy-sweep throttle. */
export function resetEscrowSweepThrottle(): void {
  lastSweepAt = 0;
}

/**
 * Administrative release. Money may only move through this path when an admin
 * supplies a reason; `force` allows releasing an escrow that the timer has not
 * reached yet, but an open dispute still blocks it.
 */
export async function releaseEscrowByAdmin(input: {
  escrowId: string;
  actor: AuditActor | null;
  reason: string;
  force?: boolean;
  request?: AuditRequestMeta;
}): Promise<EscrowDocument> {
  const escrow = await Escrow.findById(input.escrowId);
  if (!escrow) throw createError("Escrow record not found", 404);

  const outcome = await releaseEscrowForOrder(escrow.order, {
    actor: input.actor,
    reason: input.reason,
    request: input.request,
    force: input.force,
  });

  if (!outcome.released) {
    throw createError(
      RELEASE_BLOCK_MESSAGES[outcome.reason as EscrowReleaseBlock] ??
        "This escrow cannot be released.",
      outcome.reason === "open_dispute" ? 409 : 400,
    );
  }

  return outcome.escrow!;
}
