import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  disputeFindById,
  orderFindById,
  escrowFindOne,
  checkEscrowRelease,
  releaseEscrowForOrder,
  initiateOrderRefund,
  recordActivity,
  recordAudit,
} = vi.hoisted(() => ({
  disputeFindById: vi.fn(),
  orderFindById: vi.fn(),
  escrowFindOne: vi.fn(),
  checkEscrowRelease: vi.fn(),
  releaseEscrowForOrder: vi.fn(),
  initiateOrderRefund: vi.fn(),
  recordActivity: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/models/order.model", () => ({
  default: { findById: orderFindById },
}));

vi.mock("@/models/escrow.model", () => ({
  default: { findOne: escrowFindOne },
}));

vi.mock("@/models/dispute.model", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/models/dispute.model")>();

  return { ...actual, default: { findById: disputeFindById } };
});

vi.mock("@/services/escrow/release", () => ({
  checkEscrowRelease,
  releaseEscrowForOrder,
}));

vi.mock("@/services/payments/refunds", () => ({
  initiateOrderRefund,
}));

vi.mock("@/lib/activity", () => ({
  recordActivity,
  actorFromUser: (user: { _id?: unknown; name?: string; role?: string }) => ({
    id: user?._id,
    name: user?.name ?? "System",
    role: user?.role ?? "system",
  }),
}));

vi.mock("@/lib/audit", () => ({
  recordAudit,
  auditActorFromUser: (user: { _id?: unknown; name?: string }) => ({
    id: user?._id,
    name: user?.name ?? "System",
    role: "admin",
  }),
}));

import { resolveDispute } from "@/services/disputes/query";

const DISPUTE_ID = "64b000000000000000000001";
const ORDER_ID = "64b000000000000000000002";
const ESCROW_ID = "64b000000000000000000003";

const admin = {
  _id: "64b000000000000000000009",
  name: "Super Admin",
  role: "admin",
  adminRole: "SUPER_ADMIN" as const,
  status: "active" as const,
  adminStatus: "ACTIVE" as const,
};

function disputeDocument(overrides: Record<string, unknown> = {}) {
  return {
    _id: DISPUTE_ID,
    reference: "DSP-1",
    order: ORDER_ID,
    status: "OPEN",
    resolution: null,
    resolutionOutcome: null,
    outcomeReference: null,
    outcomeError: null,
    resolvedAt: null,
    updatedAt: new Date(),
    history: [],
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function orderDocument(overrides: Record<string, unknown> = {}) {
  return {
    _id: ORDER_ID,
    orderNumber: "RQ-1",
    status: "delivered",
    deliveredAt: new Date("2026-11-19T12:00:00.000Z"),
    paymentStatus: "paid",
    total: 55000,
    ...overrides,
  };
}

function escrowDocument(overrides: Record<string, unknown> = {}) {
  return {
    _id: ESCROW_ID,
    order: ORDER_ID,
    status: "held",
    ...overrides,
  };
}

const input = {
  resolution: "Customer received a damaged item and support approved a refund.",
  note: "Photos on file.",
};

beforeEach(() => {
  vi.clearAllMocks();
  orderFindById.mockResolvedValue(orderDocument() as never);
  escrowFindOne.mockResolvedValue(escrowDocument() as never);
  checkEscrowRelease.mockReturnValue({ releasable: true, blockedBy: null });
  releaseEscrowForOrder.mockResolvedValue({
    released: true,
    reason: "released",
    escrow: { _id: ESCROW_ID },
  });
  initiateOrderRefund.mockResolvedValue({
    state: "processing",
    payment: { _id: "payment-1" },
  });
});

describe("resolveDispute — release outcome", () => {
  it("releases escrow to the vendor and records the outcome", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);

    const result = await resolveDispute(
      DISPUTE_ID,
      admin,
      { ...input, outcome: "release" },
    );

    expect(releaseEscrowForOrder).toHaveBeenCalledWith(
      ORDER_ID,
      expect.objectContaining({ force: true, reason: input.resolution }),
    );
    expect(initiateOrderRefund).not.toHaveBeenCalled();
    expect(result.status).toBe("RESOLVED");
    expect(result.resolutionOutcome).toBe("release");
    expect(result.outcomeReference).toBe(ESCROW_ID);
    expect(result.outcomeError).toBeNull();
    expect(result.history.at(-1)).toMatchObject({
      action: "resolved",
      fromStatus: "OPEN",
      toStatus: "RESOLVED",
    });
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Dispute resolved — vendor paid",
        metadata: expect.objectContaining({ outcome: "release" }),
      }),
    );
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "dispute.resolved" }),
    );
  });

  it("keeps the case open when there is no escrow", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);
    escrowFindOne.mockResolvedValue(null as never);

    await expect(
      resolveDispute(DISPUTE_ID, admin, { ...input, outcome: "release" }),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(dispute.save).not.toHaveBeenCalled();
    expect(releaseEscrowForOrder).not.toHaveBeenCalled();
  });

  it("refuses to release an escrow that was already refunded", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);
    escrowFindOne.mockResolvedValue(
      escrowDocument({ status: "refunded" }) as never,
    );

    await expect(
      resolveDispute(DISPUTE_ID, admin, { ...input, outcome: "release" }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(dispute.save).not.toHaveBeenCalled();
  });

  it("does not resolve when the escrow guard rejects the release", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);
    checkEscrowRelease.mockReturnValue({
      releasable: false,
      blockedBy: "not_delivered",
    });

    await expect(
      resolveDispute(DISPUTE_ID, admin, { ...input, outcome: "release" }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(dispute.save).not.toHaveBeenCalled();
  });

  it("records a visible error if the release loses a race", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);
    releaseEscrowForOrder.mockResolvedValue({
      released: false,
      reason: "not_held",
    });

    const result = await resolveDispute(DISPUTE_ID, admin, {
      ...input,
      outcome: "release",
    });

    expect(result.status).toBe("RESOLVED");
    expect(result.outcomeError).toContain("not_held");
    expect(recordActivity).toHaveBeenCalled();
  });
});

describe("resolveDispute — refund outcome", () => {
  it("refunds the full order and records the provider state", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);

    const result = await resolveDispute(DISPUTE_ID, admin, {
      ...input,
      outcome: "refund",
    });

    expect(initiateOrderRefund).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: ORDER_ID, reason: input.resolution }),
    );
    expect(escrowFindOne).not.toHaveBeenCalled();
    expect(releaseEscrowForOrder).not.toHaveBeenCalled();
    expect(result.resolutionOutcome).toBe("refund");
    expect(result.outcomeReference).toBe("processing");
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Dispute resolved — customer refunded" }),
    );
  });

  it("refuses to refund an order with no captured payment", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);
    orderFindById.mockResolvedValue(
      orderDocument({ paymentStatus: "pending" }) as never,
    );

    await expect(
      resolveDispute(DISPUTE_ID, admin, { ...input, outcome: "refund" }),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(initiateOrderRefund).not.toHaveBeenCalled();
    expect(dispute.save).not.toHaveBeenCalled();
  });

  it("does not mark the dispute resolved when the provider fails", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);
    initiateOrderRefund.mockRejectedValue(new Error("Paystack unavailable"));

    await expect(
      resolveDispute(DISPUTE_ID, admin, { ...input, outcome: "refund" }),
    ).rejects.toThrow("Paystack unavailable");

    expect(dispute.save).not.toHaveBeenCalled();
  });

  it("skips the provider when the order was already refunded", async () => {
    const dispute = disputeDocument();
    disputeFindById.mockResolvedValue(dispute as never);
    orderFindById.mockResolvedValue(
      orderDocument({ paymentStatus: "refunded" }) as never,
    );

    const result = await resolveDispute(DISPUTE_ID, admin, {
      ...input,
      outcome: "refund",
    });

    expect(initiateOrderRefund).not.toHaveBeenCalled();
    expect(result.outcomeReference).toBe("already_refunded");
    expect(result.outcomeError).toBeNull();
  });

  it("refuses to resolve a dispute that is already closed", async () => {
    const dispute = disputeDocument({ status: "CLOSED" });
    disputeFindById.mockResolvedValue(dispute as never);

    await expect(
      resolveDispute(DISPUTE_ID, admin, { ...input, outcome: "refund" }),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(initiateOrderRefund).not.toHaveBeenCalled();
  });

  it("refuses to resolve a dispute twice", async () => {
    const dispute = disputeDocument({ status: "RESOLVED" });
    disputeFindById.mockResolvedValue(dispute as never);

    await expect(
      resolveDispute(DISPUTE_ID, admin, { ...input, outcome: "refund" }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
