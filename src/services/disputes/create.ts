import crypto from "node:crypto";
import Dispute, {
  disputeCategoryFor,
  disputeStatusVariants,
  normalizeDisputeStatus,
  RESOLVED_DISPUTE_STATUSES,
  UNRESOLVED_DISPUTE_STATUSES,
  type DisputeStatus,
  type DisputeType,
} from "@/models/dispute.model";
import Order, { type OrderDocument } from "@/models/order.model";
import { actorFromUser, recordActivity } from "@/lib/activity";
import { notifyVendor } from "@/services/notifications/notify";
import { createError } from "@/utils";
import type { CreateCustomerDisputeInput } from "@/schemas/dispute";

/** The customer may dispute until 48 hours after the parcel is delivered. */
export const DISPUTE_WINDOW_MS = 48 * 60 * 60 * 1000;

/** Statuses a customer can dispute from, before delivery closes the window. */
const DISPUTABLE_ORDER_STATUSES = ["shipped", "delivered"] as const;

const UNRESOLVED_VARIANTS = UNRESOLVED_DISPUTE_STATUSES.flatMap((status) =>
  disputeStatusVariants(status),
) as DisputeStatus[];

const RESOLVED_VARIANTS = RESOLVED_DISPUTE_STATUSES.flatMap((status) =>
  disputeStatusVariants(status),
);

export interface DisputeEligibility {
  eligible: boolean;
  reason: string | null;
  windowEndsAt: Date | null;
}

function deliveredAtFor(order: {
  deliveredAt?: Date | string | null;
  updatedAt?: Date | string | null;
}): Date | null {
  const value = order.deliveredAt ?? order.updatedAt ?? null;
  if (!value) return null;

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * When the dispute window closes for an order. Shipped orders stay open until
 * delivery is recorded, so this only returns a date once the order is delivered.
 */
export function disputeWindowEndsAt(order: {
  status?: string | null;
  deliveredAt?: Date | string | null;
  updatedAt?: Date | string | null;
}): Date | null {
  if (order.status !== "delivered") return null;

  const delivered = deliveredAtFor(order);
  if (!delivered) return null;

  return new Date(delivered.getTime() + DISPUTE_WINDOW_MS);
}

/**
 * Pure eligibility check shared by the order payload and the create endpoint,
 * so the button the customer sees and the rule the API enforces cannot drift.
 */
export function disputeEligibility(
  order: {
    status?: string | null;
    paymentStatus?: string | null;
    deliveredAt?: Date | string | null;
    updatedAt?: Date | string | null;
  },
  options: { hasOpenDispute?: boolean; now?: Date } = {},
): DisputeEligibility {
  const now = options.now ?? new Date();

  if (order.paymentStatus === "refunded") {
    return {
      eligible: false,
      reason: "This order has already been refunded.",
      windowEndsAt: null,
    };
  }

  if (
    !DISPUTABLE_ORDER_STATUSES.includes(
      (order.status ?? "") as (typeof DISPUTABLE_ORDER_STATUSES)[number],
    )
  ) {
    return {
      eligible: false,
      reason:
        order.status === "cancelled"
          ? "This order was cancelled."
          : "You can raise a dispute once the store has shipped your order.",
      windowEndsAt: disputeWindowEndsAt(order),
    };
  }

  if (options.hasOpenDispute) {
    return {
      eligible: false,
      reason: "A dispute is already open for this order.",
      windowEndsAt: disputeWindowEndsAt(order),
    };
  }

  if (order.status === "delivered") {
    const endsAt = disputeWindowEndsAt(order);

    if (!endsAt) {
      return {
        eligible: false,
        reason: "The delivery date is not recorded yet.",
        windowEndsAt: null,
      };
    }

    if (now.getTime() > endsAt.getTime()) {
      return {
        eligible: false,
        reason: "The 48-hour window to raise a dispute has closed.",
        windowEndsAt: endsAt,
      };
    }

    return { eligible: true, reason: null, windowEndsAt: endsAt };
  }

  return { eligible: true, reason: null, windowEndsAt: null };
}

function disputePriority(type: DisputeType): "low" | "medium" | "high" {
  if (type === "non_delivery" || type === "refund") return "high";
  if (type === "damaged_item") return "high";
  return "medium";
}

function disputeReference() {
  return `DSP-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(
    1000,
    9999,
  )}`;
}

export interface CreatedDispute {
  dispute: Record<string, unknown>;
  order: OrderDocument;
  windowEndsAt: Date | null;
}

/**
 * Creates a customer dispute for one sub-order.
 *
 * The order is always looked up by `_id` **and** `customer`, so a customer can
 * never dispute somebody else's order by guessing an id. An open dispute blocks
 * the escrow release (see `services/escrow/release.ts`), which is what keeps the
 * vendor's money frozen until support resolves the case.
 */
export async function createCustomerDispute(
  customer: {
    _id?: unknown;
    name?: string | null;
    role?: string | null;
    adminRole?: string | null;
  },
  orderId: string,
  input: CreateCustomerDisputeInput,
  options: { now?: Date } = {},
): Promise<CreatedDispute> {
  const now = options.now ?? new Date();
  const order = await Order.findOne({
    _id: orderId,
    customer: String(customer._id),
  });

  if (!order) throw createError("Order not found", 404);

  const hasOpenDispute =
    (await Dispute.countDocuments({
      order: order._id,
      status: { $in: UNRESOLVED_VARIANTS },
    })) > 0;

  const eligibility = disputeEligibility(order, { hasOpenDispute, now });

  if (!eligibility.eligible) {
    throw createError(eligibility.reason ?? "This order cannot be disputed.", 409);
  }

  const type = input.type;
  const category = disputeCategoryFor(type);

  const dispute = await Dispute.create({
    reference: disputeReference(),
    order: order._id,
    raisedBy: order.customer,
    store: order.store,
    vendor: order.vendor,
    type,
    category,
    status: "OPEN",
    priority: disputePriority(type),
    subject: input.subject,
    description: input.description,
    history: [
      {
        action: "created",
        fromStatus: null,
        toStatus: "OPEN",
        note: "Dispute raised by the customer.",
        actor: order.customer,
        createdAt: now,
      },
    ],
  });

  await recordActivity({
    type: "dispute_created",
    channel: "administration",
    title: "Dispute opened",
    description: `A customer disputed order ${order.orderNumber}: ${input.subject}.`,
    actor: actorFromUser(customer),
    subject: {
      type: "dispute",
      id: dispute._id,
      label: dispute.reference,
    },
    href: `/disputes/${dispute._id}`,
    metadata: {
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      type,
      category,
    },
  });

  await notifyVendor({
    recipient: order.vendor,
    type: "dispute_created",
    title: "Customer opened a dispute",
    message: `Order ${order.orderNumber} has an open dispute. Its earnings stay on hold until Routiq resolves the case.`,
    href: `/orders/${order._id}`,
    metadata: {
      disputeId: String(dispute._id),
      reference: dispute.reference,
      orderId: String(order._id),
      orderNumber: order.orderNumber,
    },
  });

  return {
    dispute: {
      ...dispute.toObject(),
      status: normalizeDisputeStatus(String(dispute.status)) ?? "OPEN",
      category,
      isOpen: true,
    },
    order,
    windowEndsAt: eligibility.windowEndsAt,
  };
}

/** Unresolved dispute helper used by order payload mapping. */
export function isUnresolvedDispute(status?: string | null) {
  const normalised = normalizeDisputeStatus(status);
  return normalised ? UNRESOLVED_VARIANTS.includes(normalised) : false;
}

export { RESOLVED_VARIANTS, UNRESOLVED_VARIANTS };
