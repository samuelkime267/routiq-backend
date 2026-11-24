import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  orderFindOne,
  shipmentFindOne,
  scheduleEscrowRelease,
  releaseEscrowForOrder,
  initiateOrderRefund,
  recordActivity,
  assertVendorCanSell,
} = vi.hoisted(() => ({
  orderFindOne: vi.fn(),
  shipmentFindOne: vi.fn(),
  scheduleEscrowRelease: vi.fn(),
  releaseEscrowForOrder: vi.fn(),
  initiateOrderRefund: vi.fn(),
  recordActivity: vi.fn(),
  assertVendorCanSell: vi.fn(),
}));

vi.mock("@/models/order.model", () => ({
  default: { findOne: orderFindOne, findById: vi.fn() },
}));

vi.mock("@/models/shipment.model", () => ({
  default: { findOne: shipmentFindOne },
}));

vi.mock("@/models/payment.model", () => ({ default: {} }));
vi.mock("@/models/store.model", () => ({ default: {} }));
vi.mock("@/models/escrow.model", () => ({ default: {} }));

vi.mock("@/services/vendorPortal/access", () => ({
  assertVendorCanSell,
}));

vi.mock("@/services/escrow/release", () => ({
  scheduleEscrowRelease,
  releaseEscrowForOrder,
}));

vi.mock("@/services/payments/refunds", () => ({
  initiateOrderRefund,
}));

vi.mock("@/lib/activity", () => ({
  actorFromUser: (user: { _id: unknown; name: string; role: string }) => ({
    id: user._id,
    name: user.name,
    role: user.role,
  }),
  recordActivity,
}));

vi.mock("@/services/orders/query", () => ({
  queryOrders: vi.fn(),
  loadOrderGroupContext: vi.fn(),
  orderGroupKey: vi.fn(),
  orderTimelineForContext: vi.fn(),
  groupSummary: vi.fn(),
}));

vi.mock("@/services/orders/status", () => ({
  deriveFulfillmentStatus: vi.fn(),
  deriveMasterOrderStatus: vi.fn(),
  deriveMasterPaymentStatus: vi.fn(),
}));

vi.mock("@/services/orders/timeline", () => ({
  buildOrderTimeline: vi.fn(),
}));

import { cancelCustomerOrder } from "@/services/orders/customer";
import { transitionVendorOrder } from "@/services/vendorPortal/orders";

const vendor = {
  _id: "vendor-1",
  name: "Ada Stores",
  role: "vendor",
} as never;

const store = { _id: "store-1", status: "approved" } as never;

function order(overrides: Record<string, unknown> = {}) {
  return {
    _id: "order-1",
    orderNumber: "RQ-1",
    customer: "customer-1",
    vendor: "vendor-1",
    store: "store-1",
    status: "pending",
    paymentStatus: "paid",
    timeline: [],
    cancelledAt: null,
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as never;
}

beforeEach(() => {
  vi.resetAllMocks();
  shipmentFindOne.mockResolvedValue(null);
  initiateOrderRefund.mockResolvedValue({
    state: "pending",
    refundStatus: "pending",
    amount: 10000,
  });
});

describe("transitionVendorOrder acceptance", () => {
  it("accepts a paid pending order and records the confirmed event", async () => {
    const current = order() as unknown as {
      status: string;
      timeline: Array<{ type: string }>;
      save: ReturnType<typeof vi.fn>;
    };

    await transitionVendorOrder(vendor, store, current as never, "confirmed");

    expect(current.status).toBe("confirmed");
    expect(current.timeline.map((event) => event.type)).toContain("confirmed");
    expect(current.save).toHaveBeenCalled();
    expect(initiateOrderRefund).not.toHaveBeenCalled();
  });

  it("refuses to accept an unpaid order", async () => {
    const current = order({ paymentStatus: "pending" });

    await expect(
      transitionVendorOrder(vendor, store, current, "confirmed"),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("refuses a rejection once the order has been accepted", async () => {
    const current = order({ status: "confirmed" });

    await expect(
      transitionVendorOrder(vendor, store, current, "cancelled", "Out of stock"),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(initiateOrderRefund).not.toHaveBeenCalled();
  });

  it("refunds automatically when a paid pending order is rejected", async () => {
    const current = order() as unknown as {
      status: string;
      cancelledAt: Date | null;
      timeline: Array<{ type: string }>;
      save: ReturnType<typeof vi.fn>;
    };

    await transitionVendorOrder(
      vendor,
      store,
      current as never,
      "cancelled",
      "Out of stock",
    );

    expect(current.status).toBe("cancelled");
    expect(current.cancelledAt).toBeInstanceOf(Date);
    expect(current.timeline.map((event) => event.type)).toContain("cancelled");
    expect(initiateOrderRefund).toHaveBeenCalledWith({
      orderId: "order-1",
      reason: "Vendor rejected the order: Out of stock",
      actor: { id: "vendor-1", name: "Ada Stores", role: "vendor" },
    });
  });

  it("does not refund an unpaid rejection", async () => {
    const current = order({ paymentStatus: "pending" });

    await transitionVendorOrder(vendor, store, current, "cancelled");

    expect(initiateOrderRefund).not.toHaveBeenCalled();
  });

  it("keeps the rejection when the refund provider fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    initiateOrderRefund.mockRejectedValue(new Error("provider unavailable"));

    const current = order() as unknown as {
      status: string;
      save: ReturnType<typeof vi.fn>;
    };

    await expect(
      transitionVendorOrder(vendor, store, current as never, "cancelled"),
    ).resolves.toBeTruthy();

    expect(current.status).toBe("cancelled");
    expect(current.save).toHaveBeenCalled();
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "administration",
        title: "Refund needs attention",
      }),
    );

    error.mockRestore();
  });
});

describe("cancelCustomerOrder", () => {
  it("cancels a paid pending order and starts the refund", async () => {
    const current = order() as unknown as {
      status: string;
      timeline: Array<{ type: string }>;
      save: ReturnType<typeof vi.fn>;
    };
    orderFindOne.mockResolvedValue(current);

    const result = await cancelCustomerOrder(
      "customer-1",
      "order-1",
      "Changed my mind",
    );

    expect(orderFindOne).toHaveBeenCalledWith({
      _id: "order-1",
      customer: "customer-1",
    });
    expect(current.status).toBe("cancelled");
    expect(current.timeline.map((event) => event.type)).toContain("cancelled");
    expect(initiateOrderRefund).toHaveBeenCalledWith({
      orderId: "order-1",
      reason: "Changed my mind",
    });
    expect(result.alreadyCancelled).toBe(false);
    expect(result.refund).toMatchObject({ state: "pending" });
  });

  it("refuses to cancel after the vendor accepted", async () => {
    orderFindOne.mockResolvedValue(order({ status: "confirmed" }));

    await expect(
      cancelCustomerOrder("customer-1", "order-1"),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(initiateOrderRefund).not.toHaveBeenCalled();
  });

  it("hides an order that belongs to another customer", async () => {
    orderFindOne.mockResolvedValue(null);

    await expect(
      cancelCustomerOrder("customer-2", "order-1"),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("is idempotent for an order that is already cancelled", async () => {
    const current = order() as unknown as {
      status: string;
      save: ReturnType<typeof vi.fn>;
    };
    current.status = "cancelled";
    current.save = vi.fn();
    orderFindOne.mockResolvedValue(current);

    const result = await cancelCustomerOrder("customer-1", "order-1");

    expect(result.alreadyCancelled).toBe(true);
    expect(current.save).not.toHaveBeenCalled();
  });

  it("cancels the order even when the refund request fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    initiateOrderRefund.mockRejectedValue(new Error("provider unavailable"));

    const current = order() as unknown as {
      status: string;
      save: ReturnType<typeof vi.fn>;
    };
    orderFindOne.mockResolvedValue(current);

    const result = await cancelCustomerOrder("customer-1", "order-1");

    expect(result.refund).toBeNull();
    expect(current.status).toBe("cancelled");
    expect(current.save).toHaveBeenCalled();

    error.mockRestore();
  });
});
