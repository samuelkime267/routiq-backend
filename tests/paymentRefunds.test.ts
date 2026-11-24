import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  orderFindById,
  paymentFindOne,
  paymentFindById,
  paymentFindOneAndUpdate,
  paymentUpdateOne,
  refundEscrow,
  notifyVendor,
  recordActivity,
  recordAudit,
  createPaystackRefund,
  fetchPaystackRefund,
} = vi.hoisted(() => ({
  orderFindById: vi.fn(),
  paymentFindOne: vi.fn(),
  paymentFindById: vi.fn(),
  paymentFindOneAndUpdate: vi.fn(),
  paymentUpdateOne: vi.fn(),
  refundEscrow: vi.fn(),
  notifyVendor: vi.fn(),
  recordActivity: vi.fn(),
  recordAudit: vi.fn(),
  createPaystackRefund: vi.fn(),
  fetchPaystackRefund: vi.fn(),
}));

vi.mock("@/models/order.model", () => ({
  default: { findById: orderFindById },
}));

vi.mock("@/models/payment.model", () => ({
  default: {
    findOne: paymentFindOne,
    findById: paymentFindById,
    findOneAndUpdate: paymentFindOneAndUpdate,
    updateOne: paymentUpdateOne,
  },
}));

vi.mock("@/models/escrow.model", () => ({ default: {} }));

vi.mock("@/services/escrow/refund", () => ({
  refundEscrowForOrder: refundEscrow,
}));

vi.mock("@/lib/audit", () => ({ recordAudit }));
vi.mock("@/lib/activity", () => ({ recordActivity }));
vi.mock("@/services/notifications/notify", () => ({ notifyVendor }));

vi.mock("@/services/payments/paystack", () => ({
  createPaystackRefund,
  fetchPaystackRefund,
  mapPaystackRefundStatus: (value?: string | null) => {
    const normalised = (value ?? "").trim().toLowerCase();
    if (normalised === "processed") return "processed";
    if (normalised === "failed") return "failed";
    if (normalised === "processing") return "processing";
    return "pending";
  },
}));

import {
  applyRefundWebhook,
  initiateOrderRefund,
  syncOrderRefund,
} from "@/services/payments/refunds";

function chain(value: unknown) {
  const result: Record<string, unknown> = {};
  result.sort = vi.fn(() => result);
  result.select = vi.fn(() => result);
  result.then = (resolve: unknown, reject: unknown) =>
    Promise.resolve(value).then(
      resolve as (input: unknown) => unknown,
      reject as (reason: unknown) => unknown,
    );
  return result;
}

function order(overrides: Record<string, unknown> = {}) {
  return {
    _id: "order-1",
    orderNumber: "RQ-1",
    customer: "customer-1",
    vendor: "vendor-1",
    status: "confirmed",
    paymentStatus: "paid",
    total: 10000,
    timeline: [],
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function payment(overrides: Record<string, unknown> = {}) {
  return {
    _id: "payment-1",
    order: "order-1",
    reference: "routiq-1",
    providerReference: "ps-ref-1",
    providerTransactionId: "12345",
    amount: 10000,
    platformFee: 750,
    vendorAmount: 9250,
    status: "successful",
    refundStatus: "none",
    refundAmount: 0,
    refundReason: null,
    refundReference: null,
    refundRequestedAt: null,
    refundedAt: null,
    refundFailureReason: null,
    createdAt: new Date("2026-11-01T10:00:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  refundEscrow.mockResolvedValue({ refunded: true, reason: "refunded" });
  paymentUpdateOne.mockResolvedValue({ modifiedCount: 1 });
});

describe("initiateOrderRefund", () => {
  it("refuses an order that was never paid", async () => {
    orderFindById.mockResolvedValue(order({ paymentStatus: "pending" }));
    paymentFindOne.mockReturnValue(chain(null));

    await expect(
      initiateOrderRefund({ orderId: "order-1", reason: "Customer cancelled" }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it("requests a full refund and leaves it pending", async () => {
    orderFindById.mockResolvedValue(order());
    paymentFindOne.mockReturnValue(chain(payment()));
    paymentFindOneAndUpdate.mockResolvedValue(payment({ refundStatus: "pending" }));
    createPaystackRefund.mockResolvedValue({
      id: "refund-9",
      status: "pending",
      amount: 10000,
      transactionReference: "ps-ref-1",
      raw: {},
    });

    const result = await initiateOrderRefund({
      orderId: "order-1",
      reason: "Customer cancelled before acceptance",
    });

    expect(result.state).toBe("pending");
    expect(createPaystackRefund).toHaveBeenCalledWith({
      transaction: "ps-ref-1",
      merchantNote: "Customer cancelled before acceptance",
    });
    expect(paymentFindOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: "payment-1",
        refundStatus: { $in: ["none", "failed", "processed"] },
      },
      {
        $set: expect.objectContaining({
          refundStatus: "pending",
          refundAmount: 10000,
        }),
      },
      { new: true },
    );
    expect(refundEscrow).not.toHaveBeenCalled();
  });

  it("does not call the provider twice while a refund is pending", async () => {
    orderFindById.mockResolvedValue(order());
    paymentFindOne.mockReturnValue(
      chain(payment({ refundStatus: "pending", refundAmount: 10000 })),
    );

    const result = await initiateOrderRefund({
      orderId: "order-1",
      reason: "Customer cancelled",
    });

    expect(result.state).toBe("pending");
    expect(createPaystackRefund).not.toHaveBeenCalled();
  });

  it("finalises immediately when the provider reports the refund processed", async () => {
    const current = payment();
    const refunded = payment({
      status: "refunded",
      refundStatus: "processed",
      refundAmount: 10000,
      refundedAt: new Date("2026-11-20T10:00:00.000Z"),
    });

    orderFindById.mockResolvedValue(order());
    paymentFindOne.mockReturnValue(chain(current));
    paymentFindOneAndUpdate
      .mockResolvedValueOnce(payment({ refundStatus: "pending" }))
      .mockResolvedValueOnce(refunded);
    paymentFindById.mockResolvedValue(refunded);
    createPaystackRefund.mockResolvedValue({
      id: "refund-9",
      status: "processed",
      amount: 10000,
      transactionReference: "ps-ref-1",
      raw: {},
    });

    const result = await initiateOrderRefund({
      orderId: "order-1",
      reason: "Vendor rejected the order",
      actor: { id: "admin-1", name: "Admin", role: "FINANCE_ADMIN" },
    });

    expect(result.state).toBe("processed");
    expect(refundEscrow).toHaveBeenCalledWith(
      "order-1",
      expect.objectContaining({ reason: "Vendor rejected the order" }),
    );
    expect(notifyVendor).toHaveBeenCalledWith(
      expect.objectContaining({ type: "order_refunded" }),
    );

    const saved = await orderFindById.mock.results[0].value;
    expect(saved.paymentStatus).toBe("refunded");
    expect(saved.status).toBe("refunded");
    expect(saved.timeline).toHaveLength(1);
    expect(saved.timeline[0]).toMatchObject({ type: "refunded" });
  });

  it("marks the refund failed and rethrows when the provider rejects it", async () => {
    orderFindById.mockResolvedValue(order());
    paymentFindOne.mockReturnValue(chain(payment()));
    paymentFindOneAndUpdate.mockResolvedValue(payment({ refundStatus: "pending" }));
    createPaystackRefund.mockRejectedValue(new Error("Refund window closed"));

    await expect(
      initiateOrderRefund({ orderId: "order-1", reason: "Customer cancelled" }),
    ).rejects.toThrow("Refund window closed");

    expect(paymentUpdateOne).toHaveBeenCalledWith(
      { _id: "payment-1" },
      {
        $set: {
          refundStatus: "failed",
          refundFailureReason: "Refund window closed",
        },
      },
    );
  });

  it("is idempotent for an already refunded order", async () => {
    const refunded = payment({ status: "refunded", refundStatus: "processed" });
    orderFindById.mockResolvedValue(order({ paymentStatus: "refunded", status: "refunded" }));
    paymentFindOne.mockReturnValue(chain(refunded));
    paymentFindById.mockResolvedValue(refunded);

    const result = await initiateOrderRefund({
      orderId: "order-1",
      reason: "Duplicate click",
    });

    expect(result.state).toBe("already_refunded");
    expect(createPaystackRefund).not.toHaveBeenCalled();
  });
});

describe("syncOrderRefund", () => {
  it("confirms a pending refund from the provider", async () => {
    const current = payment({
      refundStatus: "pending",
      refundAmount: 10000,
      refundReference: "refund-9",
      refundReason: "Customer cancelled",
    });

    orderFindById.mockResolvedValue(order());
    paymentFindOne.mockReturnValue(chain(current));
    paymentFindById.mockResolvedValue(current);
    paymentFindOneAndUpdate.mockResolvedValue(
      payment({ status: "refunded", refundStatus: "processed" }),
    );
    fetchPaystackRefund.mockResolvedValue({
      id: "refund-9",
      status: "processed",
      amount: 10000,
      transactionReference: "ps-ref-1",
      raw: {},
    });

    const result = await syncOrderRefund({ orderId: "order-1" });

    expect(fetchPaystackRefund).toHaveBeenCalledWith("refund-9");
    expect(result.state).toBe("processed");
    expect(refundEscrow).toHaveBeenCalled();
  });

  it("refuses to sync when no refund was requested", async () => {
    orderFindById.mockResolvedValue(order());
    paymentFindOne.mockReturnValue(chain(payment()));

    await expect(syncOrderRefund({ orderId: "order-1" })).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(fetchPaystackRefund).not.toHaveBeenCalled();
  });
});

describe("applyRefundWebhook", () => {
  it("finalises the refund described by a refund.processed event", async () => {
    const current = payment({
      refundStatus: "pending",
      refundAmount: 10000,
      refundReference: "refund-9",
      refundReason: "Customer cancelled",
    });

    paymentFindOne.mockReturnValue(chain(current));
    paymentFindById.mockResolvedValue(current);
    paymentFindOneAndUpdate.mockResolvedValue(
      payment({ status: "refunded", refundStatus: "processed" }),
    );

    const result = await applyRefundWebhook({
      event: "refund.processed",
      data: {
        id: "refund-9",
        status: "processed",
        amount: 1_000_000,
        transaction: { reference: "ps-ref-1" },
      },
    });

    expect(result).toMatchObject({ handled: true, processed: true });
    expect(refundEscrow).toHaveBeenCalled();
  });

  it("ignores a refund that belongs to another platform", async () => {
    paymentFindOne.mockReturnValue(chain(null));

    const result = await applyRefundWebhook({
      event: "refund.processed",
      data: { id: "refund-x", transaction: { reference: "other-ref" } },
    });

    expect(result.handled).toBe(false);
    expect(refundEscrow).not.toHaveBeenCalled();
  });

  it("records a provider failure without refunding the escrow", async () => {
    const current = payment({
      refundStatus: "pending",
      refundReference: "refund-9",
    });

    paymentFindOne.mockReturnValue(chain(current));

    const result = await applyRefundWebhook({
      event: "refund.failed",
      data: {
        id: "refund-9",
        status: "failed",
        transaction: { reference: "ps-ref-1" },
      },
    });

    expect(result).toMatchObject({ handled: true, processed: false });
    expect(paymentUpdateOne).toHaveBeenCalledWith(
      { _id: "payment-1" },
      {
        $set: {
          refundStatus: "failed",
          refundFailureReason: "The payment provider rejected the refund.",
        },
      },
    );
    expect(refundEscrow).not.toHaveBeenCalled();
  });
});
