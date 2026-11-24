import Dispute, {
  disputeStatusVariants,
  normalizeDisputeStatus,
  type DisputeDocument,
} from "@/models/dispute.model";
import { actorFromUser, recordActivity } from "@/lib/activity";
import { createError } from "@/utils";
import type { AddDisputeEvidenceInput } from "@/schemas/dispute";

/** Statuses where new evidence is still useful to support staff. */
const OPEN_VARIANTS = ["OPEN", "UNDER_REVIEW", "AWAITING_INFORMATION"].flatMap(
  (status) =>
    disputeStatusVariants(
      status as "OPEN" | "UNDER_REVIEW" | "AWAITING_INFORMATION",
    ),
);

/**
 * Adds vendor evidence (typically a waybill photo or PDF) to an open dispute.
 *
 * The lookup is scoped to the vendor on the token, so a vendor can never attach
 * files to another store's case. Evidence is append-only: resolving a dispute
 * closes it to further changes, which keeps the record support reviewed intact.
 */
export async function addVendorDisputeEvidence(
  vendor: { _id?: unknown },
  disputeId: string,
  input: AddDisputeEvidenceInput,
): Promise<DisputeDocument> {
  if (!/^[a-f\d]{24}$/i.test(disputeId)) {
    throw createError("Dispute not found", 404);
  }

  const dispute = await Dispute.findOne({
    _id: disputeId,
    vendor: String(vendor._id),
  });

  if (!dispute) throw createError("Dispute not found", 404);

  const status = normalizeDisputeStatus(String(dispute.status));
  if (!status || !OPEN_VARIANTS.includes(status)) {
    throw createError(
      "Evidence can only be added while the dispute is open",
      409,
    );
  }

  const evidence = dispute.evidence as unknown as Array<Record<string, unknown>>;
  evidence.push({
    label: input.label,
    url: input.url,
    note: input.note ?? null,
    addedBy: vendor._id,
    createdAt: new Date(),
  });

  const history = dispute.history as unknown as Array<Record<string, unknown>>;
  history.push({
    action: "note_added",
    fromStatus: status,
    toStatus: status,
    note: `Evidence added: ${input.label}`,
    actor: vendor._id,
    createdAt: new Date(),
  });

  dispute.updatedAt = new Date();
  await dispute.save();

  await recordActivity({
    type: "dispute_evidence_added",
    channel: "administration",
    title: "Vendor added dispute evidence",
    description: `${dispute.reference}: ${input.label}.`,
    actor: actorFromUser({
      _id: vendor._id,
      name: "Vendor",
      role: "vendor",
    }),
    subject: {
      type: "dispute",
      id: dispute._id,
      label: dispute.reference,
    },
    href: `/disputes/${dispute._id}`,
    metadata: {
      disputeId: String(dispute._id),
      reference: dispute.reference,
      label: input.label,
      url: input.url,
    },
  });

  return dispute;
}
