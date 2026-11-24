import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  escrowFindOne,
  escrowFindOneAndUpdate,
  recordAudit,
} = vi.hoisted(() => ({
  escrowFindOne: vi.fn(),
  escrowFindOneAndUpdate: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/models/escrow.model", () => ({
  default: {
    findOne: escrowFindOne,
    findOneAndUpdate: escrowFindOneAndUpdate,
  },
}));

vi.mock("@/lib/audit", () => ({ recordAudit }));

import { refundEscrowForOrder } from "@/services/escrow/refund";

function escrow(overrides: Record<string, unknown> = {}) {
  return {
    _id: "escrow-1",
    order: "order-1",
    payment: "payment-1",
    store: "store-1",
    vendor: "vendor-1",
    amountHeld: 9250,
    amountReleased: 0,
    amountRefunded: 0,
    status: "held",
    releaseDueAt: null,
    releasedAt: null,
    refundedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("refundEscrowForOrder", () => {
  it("moves a held escrow to refunded", async () => {
    escrowFindOne.mockResolvedValue(escrow());
    escrowFindOneAndUpdate.mockResolvedValue(
      escrow({
        status: "refunded",
        amountRefunded: 9250,
        refundedAt: new Date("2026-11-20T10:00:00.000Z"),
      }),
    );

    const result = await refundEscrowForOrder("order-1", {
      reason: "Order cancelled",
      now: new Date("2026-11-20T10:00:00.000Z"),
    });

    expect(result.refunded).toBe(true);
    expect(result.amount).toBe(9250);
    expect(escrowFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "escrow-1", status: { $in: ["held", "released"] } },
      {
        $set: expect.objectContaining({
          status: "refunded",
          amountRefunded: 9250,
        }),
      },
      { new: true },
    );
  });

  it("is a no-op when the escrow is already refunded", async () => {
    escrowFindOne.mockResolvedValue(escrow({ status: "refunded", amountRefunded: 9250 }));

    const result = await refundEscrowForOrder("order-1");

    expect(result.reason).toBe("already_refunded");
    expect(escrowFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it("reports a missing escrow instead of throwing", async () => {
    escrowFindOne.mockResolvedValue(null);

    await expect(refundEscrowForOrder("order-1")).resolves.toMatchObject({
      refunded: false,
      reason: "not_found",
    });
  });

  it("refunds a released escrow so a later dispute can still return money", async () => {
    escrowFindOne.mockResolvedValue(
      escrow({ status: "released", amountReleased: 9250 }),
    );
    escrowFindOneAndUpdate.mockResolvedValue(
      escrow({
        status: "refunded",
        amountReleased: 9250,
        amountRefunded: 9250,
      }),
    );

    const result = await refundEscrowForOrder("order-1", {
      reason: "Dispute upheld",
    });

    expect(result.refunded).toBe(true);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("writes an audit row with the previous and new state", async () => {
    escrowFindOne.mockResolvedValue(escrow());
    escrowFindOneAndUpdate.mockResolvedValue(
      escrow({ status: "refunded", amountRefunded: 9250 }),
    );

    await refundEscrowForOrder("order-1", {
      reason: "Dispute upheld",
      actor: { id: "admin-1", name: "Admin", role: "FINANCE_ADMIN" },
    });

    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "escrow.refunded",
        entityType: "escrow",
        reason: "Dispute upheld",
        previousState: { status: "held", amountRefunded: 0 },
      }),
    );
  });
});
