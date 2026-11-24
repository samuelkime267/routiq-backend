import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  escrowFind,
  escrowFindOne,
  escrowFindOneAndUpdate,
  escrowUpdateOne,
  escrowFindById,
  orderFind,
  orderFindById,
  disputeCountDocuments,
  disputeDistinct,
  notifyVendor,
  recordAudit,
} = vi.hoisted(() => ({
  escrowFind: vi.fn(),
  escrowFindOne: vi.fn(),
  escrowFindOneAndUpdate: vi.fn(),
  escrowUpdateOne: vi.fn(),
  escrowFindById: vi.fn(),
  orderFind: vi.fn(),
  orderFindById: vi.fn(),
  disputeCountDocuments: vi.fn(),
  disputeDistinct: vi.fn(),
  notifyVendor: vi.fn(),
  recordAudit: vi.fn(),
}));

vi.mock("@/models/escrow.model", () => ({
  default: {
    find: escrowFind,
    findOne: escrowFindOne,
    findOneAndUpdate: escrowFindOneAndUpdate,
    updateOne: escrowUpdateOne,
    findById: escrowFindById,
  },
}));

vi.mock("@/models/order.model", () => ({
  default: {
    find: orderFind,
    findById: orderFindById,
  },
}));

vi.mock("@/models/dispute.model", () => ({
  default: {
    countDocuments: disputeCountDocuments,
    distinct: disputeDistinct,
  },
  UNRESOLVED_DISPUTE_STATUSES: [
    "OPEN",
    "UNDER_REVIEW",
    "AWAITING_INFORMATION",
  ],
}));

vi.mock("@/lib/audit", () => ({ recordAudit }));
vi.mock("@/services/notifications/notify", () => ({ notifyVendor }));

import {
  checkEscrowRelease,
  escrowReleaseDueAt,
  maybeSweepEscrowReleases,
  releaseEscrowForOrder,
  resetEscrowSweepThrottle,
  scheduleEscrowRelease,
  sweepEscrowReleases,
  ESCROW_INSPECTION_WINDOW_MS,
} from "@/services/escrow/release";

const NOW = new Date("2026-11-19T12:00:00.000Z");

/** Chainable mock for `find(...).sort().limit().lean()`. */
function leanChain(value: unknown) {
  const chain: Record<string, unknown> = {};
  chain.sort = vi.fn(() => chain);
  chain.limit = vi.fn(() => chain);
  chain.select = vi.fn(() => chain);
  chain.lean = vi.fn().mockResolvedValue(value);
  return chain;
}

function escrow(overrides: Record<string, unknown> = {}) {
  return {
    _id: "escrow-1",
    order: "order-1",
    payment: "payment-1",
    store: "store-1",
    vendor: "vendor-1",
    amountHeld: 9500,
    amountReleased: 0,
    amountRefunded: 0,
    status: "held",
    releaseDueAt: null,
    releasedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetEscrowSweepThrottle();
  disputeCountDocuments.mockResolvedValue(0);
  disputeDistinct.mockResolvedValue([]);
  escrowUpdateOne.mockResolvedValue({ modifiedCount: 1 });
  orderFindById.mockReturnValue(
    leanChain({ status: "delivered", deliveredAt: new Date(NOW.getTime() - 3 * 86_400_000), orderNumber: "RQ-1" }),
  );
});

describe("escrowReleaseDueAt", () => {
  it("adds the two-day inspection window", () => {
    const delivered = new Date("2026-11-19T12:00:00.000Z");
    expect(escrowReleaseDueAt(delivered)?.toISOString()).toBe(
      new Date(delivered.getTime() + ESCROW_INSPECTION_WINDOW_MS).toISOString(),
    );
  });

  it("returns null when there is no usable delivery timestamp", () => {
    expect(escrowReleaseDueAt(null)).toBeNull();
    expect(escrowReleaseDueAt(undefined)).toBeNull();
    expect(escrowReleaseDueAt("not-a-date")).toBeNull();
  });
});

describe("checkEscrowRelease", () => {
  const deliveredLongAgo = {
    status: "delivered",
    deliveredAt: new Date(NOW.getTime() - 3 * 86_400_000),
  };

  it("blocks anything that is not held", () => {
    expect(
      checkEscrowRelease({
        escrow: { status: "released" },
        order: deliveredLongAgo,
        hasOpenDispute: false,
        now: NOW,
      }).blockedBy,
    ).toBe("not_held");
  });

  it("blocks when the order is missing", () => {
    expect(
      checkEscrowRelease({
        escrow: { status: "held" },
        order: null,
        hasOpenDispute: false,
        now: NOW,
      }).blockedBy,
    ).toBe("no_order");
  });

  it("blocks an undelivered order", () => {
    expect(
      checkEscrowRelease({
        escrow: { status: "held" },
        order: { status: "shipped", deliveredAt: null },
        hasOpenDispute: false,
        now: NOW,
      }).blockedBy,
    ).toBe("not_delivered");
  });

  it("blocks while the inspection window is still open", () => {
    const check = checkEscrowRelease({
      escrow: { status: "held" },
      order: {
        status: "delivered",
        deliveredAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      },
      hasOpenDispute: false,
      now: NOW,
    });

    expect(check.releasable).toBe(false);
    expect(check.blockedBy).toBe("window_open");
    expect(check.dueAt?.toISOString()).toBe(
      new Date(NOW.getTime() - 60 * 60 * 1000 + ESCROW_INSPECTION_WINDOW_MS).toISOString(),
    );
  });

  it("blocks when delivery has no timestamp", () => {
    expect(
      checkEscrowRelease({
        escrow: { status: "held" },
        order: { status: "delivered", deliveredAt: null },
        hasOpenDispute: false,
        now: NOW,
      }).blockedBy,
    ).toBe("missing_delivery_time");
  });

  it("releases once the window has closed", () => {
    expect(
      checkEscrowRelease({
        escrow: { status: "held" },
        order: deliveredLongAgo,
        hasOpenDispute: false,
        now: NOW,
      }).releasable,
    ).toBe(true);
  });

  it("never releases while a dispute is unresolved, even when forced", () => {
    const check = checkEscrowRelease({
      escrow: { status: "held" },
      order: deliveredLongAgo,
      hasOpenDispute: true,
      now: NOW,
      force: true,
    });

    expect(check.releasable).toBe(false);
    expect(check.blockedBy).toBe("open_dispute");
  });

  it("lets a forced release skip the timer for an undelivered order", () => {
    expect(
      checkEscrowRelease({
        escrow: { status: "held" },
        order: { status: "shipped", deliveredAt: null },
        hasOpenDispute: false,
        now: NOW,
        force: true,
      }).releasable,
    ).toBe(true);
  });
});

describe("releaseEscrowForOrder", () => {
  it("releases exactly once and notifies the vendor", async () => {
    escrowFindOne.mockResolvedValue(escrow());
    escrowFindOneAndUpdate.mockResolvedValue(
      escrow({ status: "released", amountReleased: 9500, releasedAt: NOW }),
    );

    const result = await releaseEscrowForOrder("order-1", { now: NOW });

    expect(result.released).toBe(true);
    expect(escrowFindOneAndUpdate).toHaveBeenCalledWith(
      { _id: "escrow-1", status: "held" },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "released",
          amountReleased: 9500,
        }),
      }),
      { new: true },
    );
    expect(notifyVendor).toHaveBeenCalledTimes(1);
  });

  it("does not notify or write when the atomic guard loses the race", async () => {
    escrowFindOne.mockResolvedValue(escrow());
    escrowFindOneAndUpdate.mockResolvedValue(null);

    const result = await releaseEscrowForOrder("order-1", { now: NOW });

    expect(result).toEqual({ released: false, reason: "not_held" });
    expect(notifyVendor).not.toHaveBeenCalled();
  });

  it("refuses to release a disputed escrow", async () => {
    escrowFindOne.mockResolvedValue(escrow());
    disputeCountDocuments.mockResolvedValue(1);

    const result = await releaseEscrowForOrder("order-1", { now: NOW });

    expect(result).toEqual({ released: false, reason: "open_dispute" });
    expect(escrowFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it("writes an audit row when an admin releases", async () => {
    escrowFindOne.mockResolvedValue(escrow());
    escrowFindOneAndUpdate.mockResolvedValue(
      escrow({ status: "released", amountReleased: 9500, releasedAt: NOW }),
    );

    await releaseEscrowForOrder("order-1", {
      now: NOW,
      actor: { id: "admin-1", name: "Admin", role: "FINANCE_ADMIN" },
      reason: "Manual release",
    });

    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "escrow.released",
        entityType: "escrow",
        reason: "Manual release",
      }),
    );
  });
});

describe("scheduleEscrowRelease", () => {
  it("writes the deadline once and ignores repeat calls with a null guard", async () => {
    const dueAt = await scheduleEscrowRelease(
      "order-1",
      new Date("2026-11-19T12:00:00.000Z"),
    );

    expect(dueAt?.toISOString()).toBe("2026-11-21T12:00:00.000Z");
    expect(escrowUpdateOne).toHaveBeenCalledWith(
      { order: "order-1", status: "held", releaseDueAt: null },
      { $set: { releaseDueAt: dueAt } },
    );
  });

  it("does nothing without a delivery timestamp", async () => {
    expect(await scheduleEscrowRelease("order-1", null)).toBeNull();
    expect(escrowUpdateOne).not.toHaveBeenCalled();
  });
});

describe("sweepEscrowReleases", () => {
  const deliveredLongAgo = new Date(NOW.getTime() - 3 * 86_400_000);
  const deliveredJustNow = new Date(NOW.getTime() - 60 * 60 * 1000);

  it("releases due escrows and counts every skip reason", async () => {
    escrowFind.mockReturnValue(
      leanChain([
        escrow({ _id: "due", order: "order-due" }),
        escrow({ _id: "waiting", order: "order-waiting" }),
        escrow({ _id: "disputed", order: "order-disputed" }),
        escrow({ _id: "undelivered", order: "order-undelivered" }),
      ]),
    );

    orderFind.mockReturnValue(
      leanChain([
        { _id: "order-due", status: "delivered", deliveredAt: deliveredLongAgo },
        { _id: "order-waiting", status: "delivered", deliveredAt: deliveredJustNow },
        { _id: "order-disputed", status: "delivered", deliveredAt: deliveredLongAgo },
        { _id: "order-undelivered", status: "shipped", deliveredAt: null },
      ]),
    );

    disputeDistinct.mockResolvedValue(["order-disputed"]);
    escrowFindOneAndUpdate.mockResolvedValue(
      escrow({ _id: "due", status: "released", amountReleased: 9500, releasedAt: NOW }),
    );

    const result = await sweepEscrowReleases({ now: NOW });

    expect(result).toMatchObject({
      scanned: 4,
      released: 1,
      skipped: {
        window_open: 1,
        open_dispute: 1,
        not_delivered: 1,
      },
    });
    expect(escrowFindOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(notifyVendor).toHaveBeenCalledTimes(1);
  });

  it("does not scan when there are no candidates", async () => {
    escrowFind.mockReturnValue(leanChain([]));

    const result = await sweepEscrowReleases({ now: NOW });

    expect(result.scanned).toBe(0);
    expect(orderFind).not.toHaveBeenCalled();
  });

  it("counts a lost race as not held instead of releasing twice", async () => {
    escrowFind.mockReturnValue(
      leanChain([escrow({ _id: "due", order: "order-due" })]),
    );
    orderFind.mockReturnValue(
      leanChain([
        { _id: "order-due", status: "delivered", deliveredAt: deliveredLongAgo },
      ]),
    );
    escrowFindOneAndUpdate.mockResolvedValue(null);

    const result = await sweepEscrowReleases({ now: NOW });

    expect(result.released).toBe(0);
    expect(result.skipped.not_held).toBe(1);
  });
});

describe("maybeSweepEscrowReleases", () => {
  it("throttles repeated lazy sweeps", async () => {
    escrowFind.mockReturnValue(leanChain([]));

    const first = await maybeSweepEscrowReleases(NOW);
    const second = await maybeSweepEscrowReleases(
      new Date(NOW.getTime() + 1_000),
    );

    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(escrowFind).toHaveBeenCalledTimes(1);
  });

  it("swallows sweep failures so reads keep working", async () => {
    escrowFind.mockImplementation(() => {
      throw new Error("mongo down");
    });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(maybeSweepEscrowReleases(NOW)).resolves.toBeNull();
    expect(spy).toHaveBeenCalled();

    spy.mockRestore();
  });
});
