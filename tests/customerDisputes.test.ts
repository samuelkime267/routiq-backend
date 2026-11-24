import { beforeEach, describe, expect, it, vi } from "vitest";
import Dispute from "@/models/dispute.model";
import Order from "@/models/order.model";
import {
  createCustomerDispute,
  disputeEligibility,
  disputeWindowEndsAt,
} from "@/services/disputes/create";

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date("2026-11-20T12:00:00.000Z");

function order(overrides: Record<string, unknown> = {}) {
  return {
    _id: "order-1",
    orderNumber: "RQ-1",
    customer: "customer-1",
    vendor: "vendor-1",
    store: "store-1",
    status: "shipped",
    paymentStatus: "paid",
    deliveredAt: null,
    updatedAt: new Date("2026-11-19T12:00:00.000Z"),
    ...overrides,
  };
}

function dispute(overrides: Record<string, unknown> = {}) {
  const base = {
    _id: "dispute-1",
    reference: "DSP-1",
    order: "order-1",
    raisedBy: "customer-1",
    store: "store-1",
    vendor: "vendor-1",
    type: "non_delivery",
    category: "delivery",
    status: "OPEN",
    priority: "high",
    subject: "Parcel never arrived",
    description: "The tracking has not moved in five days.",
    history: [],
    ...overrides,
  };

  return {
    ...base,
    toObject: () => ({ ...base }),
  };
}

const customer = {
  _id: "customer-1",
  name: "Ada Checkout",
  role: "user",
};

const input = {
  type: "non_delivery" as const,
  subject: "Parcel never arrived",
  description: "The tracking has not moved in five days.",
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(Order, "findOne").mockResolvedValue(order() as never);
  vi.spyOn(Dispute, "countDocuments").mockResolvedValue(0 as never);
  vi.spyOn(Dispute, "create").mockResolvedValue(dispute() as never);
});

describe("disputeWindowEndsAt", () => {
  it("closes 48 hours after delivery", () => {
    const endsAt = disputeWindowEndsAt(
      order({
        status: "delivered",
        deliveredAt: new Date("2026-11-20T00:00:00.000Z"),
      }),
    );

    expect(endsAt?.toISOString()).toBe("2026-11-22T00:00:00.000Z");
  });

  it("has no window while the order is still shipped", () => {
    expect(disputeWindowEndsAt(order())).toBeNull();
  });
});

describe("disputeEligibility", () => {
  it("blocks orders that have not shipped", () => {
    const result = disputeEligibility(order({ status: "processing" }), { now });

    expect(result.eligible).toBe(false);
    expect(result.reason).toContain("shipped");
  });

  it("allows a shipped order", () => {
    expect(disputeEligibility(order(), { now }).eligible).toBe(true);
  });

  it("allows a delivered order inside the 48-hour window", () => {
    const result = disputeEligibility(
      order({
        status: "delivered",
        deliveredAt: new Date(now.getTime() - DAY_MS),
      }),
      { now },
    );

    expect(result.eligible).toBe(true);
    expect(result.windowEndsAt).toBeInstanceOf(Date);
  });

  it("blocks a delivered order after 48 hours", () => {
    const result = disputeEligibility(
      order({
        status: "delivered",
        deliveredAt: new Date(now.getTime() - 3 * DAY_MS),
      }),
      { now },
    );

    expect(result.eligible).toBe(false);
    expect(result.reason).toContain("48-hour");
  });

  it("blocks a second dispute while one is open", () => {
    const result = disputeEligibility(order(), {
      now,
      hasOpenDispute: true,
    });

    expect(result.eligible).toBe(false);
    expect(result.reason).toContain("already open");
  });

  it("blocks refunded orders", () => {
    const result = disputeEligibility(
      order({ status: "refunded", paymentStatus: "refunded" }),
      { now },
    );

    expect(result.eligible).toBe(false);
  });
});

describe("createCustomerDispute", () => {
  it("opens a dispute scoped to the customer's own order", async () => {
    const result = await createCustomerDispute(customer, "order-1", input, {
      now,
    });

    expect(Order.findOne).toHaveBeenCalledWith({
      _id: "order-1",
      customer: "customer-1",
    });
    expect(Dispute.create).toHaveBeenCalledWith(
      expect.objectContaining({
        order: "order-1",
        raisedBy: "customer-1",
        vendor: "vendor-1",
        store: "store-1",
        type: "non_delivery",
        category: "delivery",
        status: "OPEN",
        priority: "high",
        subject: "Parcel never arrived",
        history: [
          expect.objectContaining({
            action: "created",
            toStatus: "OPEN",
            actor: "customer-1",
          }),
        ],
      }),
    );
    expect(result.dispute).toMatchObject({
      reference: "DSP-1",
      status: "OPEN",
      isOpen: true,
    });
  });

  it("hides another customer's order", async () => {
    vi.spyOn(Order, "findOne").mockResolvedValue(null as never);

    await expect(
      createCustomerDispute(customer, "order-1", input, { now }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it("refuses a duplicate while a dispute is unresolved", async () => {
    vi.spyOn(Dispute, "countDocuments").mockResolvedValue(1 as never);

    await expect(
      createCustomerDispute(customer, "order-1", input, { now }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(Dispute.create).not.toHaveBeenCalled();
  });

  it("refuses an order outside the dispute window", async () => {
    vi.spyOn(Order, "findOne").mockResolvedValue(
      order({
        status: "delivered",
        deliveredAt: new Date(now.getTime() - 4 * DAY_MS),
      }) as never,
    );

    await expect(
      createCustomerDispute(customer, "order-1", input, { now }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(Dispute.create).not.toHaveBeenCalled();
  });
});
