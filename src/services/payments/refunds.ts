import Order, { type OrderDocument } from "@/models/order.model";
import Payment, {
  type PaymentDocument,
  type PaymentRefundStatus,
} from "@/models/payment.model";
import { recordActivity } from "@/lib/activity";
import { recordAudit, type AuditActor, type AuditRequestMeta } from "@/lib/audit";
import { notifyVendor } from "@/services/notifications/notify";
import { refundEscrowForOrder } from "@/services/escrow/refund";
import {
  createPaystackRefund,
  fetchPaystackRefund,
  mapPaystackRefundStatus,
  type PaystackRefundResult,
} from "./paystack";
import { createError } from "@/utils";

export type RefundRequestState =
  | "requested"
  | "pending"
  | "processed"
  | "failed"
  | "already_refunded";

export interface RefundOutcome {
  orderId: string;
  state: RefundRequestState;
  refundStatus: PaymentRefundStatus;
  /** Whole Naira. */
  amount: number;
  message: string;
}

interface RefundActorInput {
  actor?: AuditActor | null;
  request?: AuditRequestMeta;
  now?: Date;
}

function providerTransaction(payment: PaymentDocument): string {
  return (
    payment.providerReference?.trim() ||
    payment.reference?.trim() ||
    payment.providerTransactionId?.trim() ||
    ""
  );
}

/**
 * Applies a provider-confirmed refund to the payment, the escrow ledger and the
 * order. Every write is guarded so a webhook retry cannot refund twice.
 */
export async function finalizeOrderRefund(
  input: {
    orderId: string;
    paymentId?: string | null;
    refundedAt?: Date;
    reason?: string | null;
    source?: "webhook" | "admin" | "system";
  } & RefundActorInput,
): Promise<{
  order: OrderDocument;
  payment: PaymentDocument | null;
  escrowRefunded: boolean;
}> {
  const order = await Order.findById(input.orderId);
  if (!order) throw createError("Order not found", 404);

  const payment = input.paymentId
    ? await Payment.findById(input.paymentId)
    : await Payment.findOne({
        order: order._id,
        status: { $in: ["successful", "refunded"] },
      }).sort({ createdAt: -1 });

  const refundedAt = input.refundedAt ?? input.now ?? new Date();
  let paymentChanged = false;

  if (payment && payment.status !== "refunded") {
    const updated = await Payment.findOneAndUpdate(
      { _id: payment._id, status: "successful" },
      {
        $set: {
          status: "refunded",
          refundStatus: "processed",
          refundAmount: payment.refundAmount || payment.amount,
          refundedAt,
          refundFailureReason: null,
        },
      },
      { new: true },
    );

    paymentChanged = Boolean(updated);
  } else if (payment && payment.refundStatus !== "processed") {
    await Payment.updateOne(
      { _id: payment._id },
      {
        $set: {
          refundStatus: "processed",
          refundedAt: payment.refundedAt ?? refundedAt,
          refundFailureReason: null,
        },
      },
    );
  }

  const escrowOutcome = await refundEscrowForOrder(order._id, {
    reason: input.reason ?? "Order refunded",
    actor: input.actor ?? null,
    request: input.request,
    now: refundedAt,
  });

  const alreadyRefunded =
    order.paymentStatus === "refunded" &&
    (order.status === "refunded" || order.status === "cancelled");

  if (!alreadyRefunded) {
    order.paymentStatus = "refunded";

    // A cancelled order keeps its cancellation status; everything else becomes
    // `refunded` so the money state is obvious in order lists.
    if (order.status !== "cancelled") order.status = "refunded";

    order.timeline = order.timeline ?? [];
    const recorded = order.timeline.some(
      (event) =>
        event.type === "refunded" &&
        Math.abs(
          (event.occurredAt?.getTime?.() ?? 0) - refundedAt.getTime(),
        ) < 5_000,
    );

    if (!recorded) {
      order.timeline.push({
        type: "refunded",
        occurredAt: refundedAt,
        description: input.reason ?? "Payment refunded to the customer.",
        source: input.source ?? "system",
      });
    }

    await order.save();
  }

  if (paymentChanged || escrowOutcome.refunded) {
    await notifyVendor({
      recipient: order.vendor,
      type: "order_refunded",
      title: "Order refunded",
      message: `Order ${order.orderNumber} was refunded to the customer. The related escrow is no longer payable.`,
      href: "/orders",
      metadata: {
        orderId: String(order._id),
        orderNumber: order.orderNumber,
        amount: payment?.refundAmount ?? payment?.amount ?? 0,
      },
    });

    await recordActivity({
      type: "order_refunded",
      title: "Order refunded",
      description: `Payment for ${order.orderNumber} was refunded to the customer.`,
      actor: input.actor
        ? {
            id: input.actor.id,
            name: input.actor.name ?? "Administrator",
            role: input.actor.role ?? "admin",
          }
        : { name: "Payment provider", role: "system" },
      subject: { type: "order", id: order._id, label: order.orderNumber },
      href: `/orders/${order.orderNumber}`,
      metadata: {
        paymentId: payment ? String(payment._id) : null,
        amount: payment?.refundAmount ?? payment?.amount ?? 0,
        source: input.source ?? "system",
      },
    });
  }

  if (input.actor && paymentChanged) {
    await recordAudit({
      actor: input.actor,
      action: "payment.refunded",
      entityType: "payment",
      entityId: payment?._id,
      entityLabel: order.orderNumber,
      previousState: { status: "successful", refundStatus: "pending" },
      newState: { status: "refunded", refundStatus: "processed" },
      reason: input.reason ?? null,
      metadata: { orderId: String(order._id) },
      request: input.request,
    });
  }

  return { order, payment, escrowRefunded: escrowOutcome.refunded };
}

async function markRefundFailed(
  paymentId: unknown,
  reason: string,
  input: RefundActorInput = {},
) {
  await Payment.updateOne(
    { _id: paymentId },
    {
      $set: {
        refundStatus: "failed",
        refundFailureReason: reason.slice(0, 500),
      },
    },
  );

  if (input.actor) {
    await recordAudit({
      actor: input.actor,
      action: "payment.refund_failed",
      entityType: "payment",
      entityId: paymentId,
      previousState: { refundStatus: "pending" },
      newState: { refundStatus: "failed" },
      reason,
      request: input.request,
    });
  }
}

async function applyProviderRefund(
  payment: PaymentDocument,
  result: PaystackRefundResult,
  input: RefundActorInput & {
    reason?: string | null;
    source?: "webhook" | "admin" | "system";
  },
): Promise<RefundOutcome> {
  if (result.id) {
    await Payment.updateOne(
      { _id: payment._id },
      { $set: { refundReference: result.id } },
    );
  }

  if (result.status === "processed") {
    const finalized = await finalizeOrderRefund({
      orderId: String(payment.order),
      paymentId: String(payment._id),
      refundedAt: input.now,
      reason: input.reason ?? payment.refundReason ?? "Order refunded",
      source: input.source ?? "system",
      actor: input.actor ?? null,
      request: input.request,
    });

    return {
      orderId: String(finalized.order._id),
      state: "processed",
      refundStatus: "processed",
      amount: result.amount || payment.refundAmount || payment.amount,
      message: "Refund processed and the customer was credited.",
    };
  }

  if (result.status === "failed") {
    await markRefundFailed(
      payment._id,
      "The payment provider rejected the refund.",
      input,
    );

    return {
      orderId: String(payment.order),
      state: "failed",
      refundStatus: "failed",
      amount: result.amount || payment.refundAmount || payment.amount,
      message: "The payment provider rejected the refund.",
    };
  }

  return {
    orderId: String(payment.order),
    state: "pending",
    refundStatus: "pending",
    amount: result.amount || payment.refundAmount || payment.amount,
    message:
      "Refund submitted to the payment provider. It will complete once the provider confirms it.",
  };
}

/**
 * Requests a full refund for a paid order.
 *
 * Idempotent: a second call while a refund is pending returns the pending state
 * instead of charging the provider twice. The claim happens before the provider
 * call so two concurrent requests cannot both reach Paystack.
 */
export async function initiateOrderRefund(
  input: {
    orderId: string;
    reason: string;
  } & RefundActorInput,
): Promise<RefundOutcome> {
  const now = input.now ?? new Date();
  const order = await Order.findById(input.orderId);
  if (!order) throw createError("Order not found", 404);

  const payment = await Payment.findOne({
    order: order._id,
    status: { $in: ["successful", "refunded"] },
  }).sort({ createdAt: -1 });

  if (order.paymentStatus === "refunded" || payment?.status === "refunded") {
    if (payment) {
      await finalizeOrderRefund({
        orderId: String(order._id),
        paymentId: String(payment._id),
        refundedAt: payment.refundedAt ?? now,
        reason: input.reason,
        source: "system",
        actor: input.actor ?? null,
        request: input.request,
        now,
      });
    }

    return {
      orderId: String(order._id),
      state: "already_refunded",
      refundStatus: "processed",
      amount: payment?.refundAmount ?? payment?.amount ?? 0,
      message: "This order has already been refunded.",
    };
  }

  if (order.paymentStatus !== "paid" || !payment) {
    throw createError("Only a paid order can be refunded.", 409);
  }

  if (payment.refundStatus === "pending") {
    return {
      orderId: String(order._id),
      state: "pending",
      refundStatus: "pending",
      amount: payment.refundAmount || payment.amount,
      message: "A refund is already in progress for this order.",
    };
  }

  const transaction = providerTransaction(payment);
  if (!transaction) {
    throw createError(
      "This payment has no provider reference, so it cannot be refunded through Paystack.",
      409,
    );
  }

  const claimed = await Payment.findOneAndUpdate(
    { _id: payment._id, refundStatus: { $in: ["none", "failed", "processed"] } },
    {
      $set: {
        refundStatus: "pending",
        refundAmount: payment.amount,
        refundReason: input.reason,
        refundRequestedAt: now,
        refundFailureReason: null,
      },
    },
    { new: true },
  );

  if (!claimed) {
    return {
      orderId: String(order._id),
      state: "pending",
      refundStatus: "pending",
      amount: payment.refundAmount || payment.amount,
      message: "A refund is already in progress for this order.",
    };
  }

  let result: PaystackRefundResult;

  try {
    result = await createPaystackRefund({
      transaction,
      merchantNote: input.reason,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "The refund request failed.";

    await markRefundFailed(claimed._id, message, input);
    throw error;
  }

  if (input.actor) {
    await recordAudit({
      actor: input.actor,
      action: "payment.refund_requested",
      entityType: "payment",
      entityId: claimed._id,
      entityLabel: order.orderNumber,
      previousState: { refundStatus: "none" },
      newState: {
        refundStatus: "pending",
        refundAmount: claimed.refundAmount,
        refundReference: result.id,
      },
      reason: input.reason,
      metadata: { orderId: String(order._id), provider: "paystack" },
      request: input.request,
    });
  }

  return applyProviderRefund(claimed, result, {
    ...input,
    source: "admin",
    now,
  });
}

/**
 * Polls the provider for the current state of a pending refund. This is the
 * fallback for environments where the refund webhook is not registered.
 */
export async function syncOrderRefund(
  input: {
    orderId: string;
  } & RefundActorInput,
): Promise<RefundOutcome> {
  const order = await Order.findById(input.orderId);
  if (!order) throw createError("Order not found", 404);

  const payment = await Payment.findOne({
    order: order._id,
    status: { $in: ["successful", "refunded"] },
  }).sort({ createdAt: -1 });

  if (!payment) throw createError("No payment found for this order.", 404);

  if (payment.status === "refunded") {
    return {
      orderId: String(order._id),
      state: "already_refunded",
      refundStatus: "processed",
      amount: payment.refundAmount || payment.amount,
      message: "This order has already been refunded.",
    };
  }

  if (!payment.refundReference) {
    throw createError(
      "No refund has been requested from the provider for this order.",
      409,
    );
  }

  const result = await fetchPaystackRefund(payment.refundReference);

  return applyProviderRefund(payment, result, {
    ...input,
    reason: payment.refundReason,
    source: "admin",
    now: input.now,
  });
}

function extractReference(data: Record<string, unknown>): string {
  if (typeof data.reference === "string" && data.reference.trim()) {
    return data.reference.trim();
  }

  const transaction = data.transaction;

  if (typeof transaction === "string" && transaction.trim()) {
    return transaction.trim();
  }

  if (transaction && typeof transaction === "object") {
    const reference = (transaction as { reference?: unknown }).reference;
    if (typeof reference === "string" && reference.trim()) {
      return reference.trim();
    }
  }

  return "";
}

export interface RefundWebhookOutcome {
  handled: boolean;
  processed: boolean;
  message: string;
}

/**
 * Applies a Paystack `refund.*` event. Refund payloads carry the refund id and
 * the original transaction rather than our checkout reference, so both are used
 * to find the payment.
 */
export async function applyRefundWebhook(input: {
  event: string;
  data: Record<string, unknown>;
  now?: Date;
}): Promise<RefundWebhookOutcome> {
  const now = input.now ?? new Date();
  const refundId =
    input.data.id === undefined || input.data.id === null
      ? ""
      : String(input.data.id);
  const reference = extractReference(input.data);

  let payment: PaymentDocument | null = null;

  if (refundId) {
    payment = await Payment.findOne({ refundReference: refundId });
  }

  if (!payment && reference) {
    payment = await Payment.findOne({
      $or: [{ providerReference: reference }, { reference }],
      status: { $in: ["successful", "refunded"] },
    }).sort({ createdAt: -1 });
  }

  if (!payment) {
    return {
      handled: false,
      processed: false,
      message: "Refund event does not match a Routiq payment.",
    };
  }

  const declared =
    typeof input.data.status === "string" ? input.data.status : null;
  const status = mapPaystackRefundStatus(
    input.event === "refund.processed"
      ? "processed"
      : input.event === "refund.failed"
        ? "failed"
        : declared,
  );

  const result: PaystackRefundResult = {
    id: refundId || payment.refundReference || null,
    status,
    amount: Math.round(Number(input.data.amount ?? 0) / 100),
    transactionReference: reference || null,
    raw: input.data,
  };

  const outcome = await applyProviderRefund(payment, result, {
    reason: payment.refundReason ?? "Order refunded",
    source: "webhook",
    now,
  });

  return {
    handled: true,
    processed: outcome.state === "processed",
    message: outcome.message,
  };
}
