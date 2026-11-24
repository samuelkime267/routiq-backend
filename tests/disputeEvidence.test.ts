import { beforeEach, describe, expect, it, vi } from "vitest";

const { disputeFindOne, recordActivity } = vi.hoisted(() => ({
  disputeFindOne: vi.fn(),
  recordActivity: vi.fn(),
}));

vi.mock("@/models/dispute.model", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/models/dispute.model")>();

  return { ...actual, default: { findOne: disputeFindOne } };
});

vi.mock("@/lib/activity", () => ({
  recordActivity,
  actorFromUser: (user: { _id?: unknown; name?: string; role?: string }) => ({
    id: user?._id,
    name: user?.name ?? "System",
    role: user?.role ?? "system",
  }),
}));

import { addDisputeEvidenceSchema } from "@/schemas/dispute";
import { addVendorDisputeEvidence } from "@/services/disputes/evidence";

const DISPUTE_ID = "64b000000000000000000001";
const VENDOR_ID = "64b000000000000000000002";

function disputeDocument(overrides: Record<string, unknown> = {}) {
  return {
    _id: DISPUTE_ID,
    reference: "DSP-1",
    status: "OPEN",
    evidence: [],
    history: [],
    updatedAt: new Date(),
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const input = {
  label: "Waybill photo",
  url: "https://res.cloudinary.com/demo/image/upload/waybill.jpg",
  note: "Courier handed over on Monday.",
};

beforeEach(() => {
  vi.clearAllMocks();
  disputeFindOne.mockResolvedValue(disputeDocument() as never);
});

describe("addVendorDisputeEvidence", () => {
  it("appends evidence and history to the vendor's open dispute", async () => {
    const dispute = disputeDocument();
    disputeFindOne.mockResolvedValue(dispute as never);

    const result = await addVendorDisputeEvidence(
      { _id: VENDOR_ID },
      DISPUTE_ID,
      input,
    );

    expect(disputeFindOne).toHaveBeenCalledWith({
      _id: DISPUTE_ID,
      vendor: VENDOR_ID,
    });
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]).toMatchObject({
      label: input.label,
      url: input.url,
      note: input.note,
      addedBy: VENDOR_ID,
    });
    expect(result.history[0]).toMatchObject({
      action: "note_added",
      note: `Evidence added: ${input.label}`,
      actor: VENDOR_ID,
    });
    expect(result.save).toHaveBeenCalled();
    expect(recordActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "dispute_evidence_added",
        subject: expect.objectContaining({ type: "dispute", id: DISPUTE_ID }),
      }),
    );
  });

  it("hides a dispute that belongs to another vendor", async () => {
    disputeFindOne.mockResolvedValue(null as never);

    await expect(
      addVendorDisputeEvidence({ _id: VENDOR_ID }, DISPUTE_ID, input),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(recordActivity).not.toHaveBeenCalled();
  });

  it("rejects a malformed dispute id", async () => {
    await expect(
      addVendorDisputeEvidence({ _id: VENDOR_ID }, "not-an-id", input),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(disputeFindOne).not.toHaveBeenCalled();
  });

  it("refuses evidence once the dispute is resolved", async () => {
    const dispute = disputeDocument({ status: "RESOLVED" });
    disputeFindOne.mockResolvedValue(dispute as never);

    await expect(
      addVendorDisputeEvidence({ _id: VENDOR_ID }, DISPUTE_ID, input),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(dispute.save).not.toHaveBeenCalled();
  });

  it("refuses evidence once the dispute is closed", async () => {
    disputeFindOne.mockResolvedValue(
      disputeDocument({ status: "CLOSED" }) as never,
    );

    await expect(
      addVendorDisputeEvidence({ _id: VENDOR_ID }, DISPUTE_ID, input),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe("addDisputeEvidenceSchema", () => {
  it("accepts a labelled upload", () => {
    expect(addDisputeEvidenceSchema.safeParse(input).success).toBe(true);
  });

  it("requires a label and an uploaded file link", () => {
    expect(
      addDisputeEvidenceSchema.safeParse({ ...input, label: "" }).success,
    ).toBe(false);
    expect(
      addDisputeEvidenceSchema.safeParse({ ...input, url: "" }).success,
    ).toBe(false);
    expect(
      addDisputeEvidenceSchema.safeParse({ ...input, url: "waybill.jpg" })
        .success,
    ).toBe(false);
  });
});
