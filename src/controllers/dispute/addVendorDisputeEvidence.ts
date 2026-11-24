import type { NextFunction, Request, Response } from "express";
import type { AddDisputeEvidenceInput } from "@/schemas/dispute";
import { addVendorDisputeEvidence } from "@/services/disputes/evidence";
import { decorateDispute } from "@/services/disputes/query";

/**
 * POST /api/v1/disputes/vendor/:disputeId/evidence
 *
 * Vendors attach a waybill photo or PDF to an open dispute. The vendor comes
 * from the access token; the service's scoped lookup proves ownership.
 */
export const addVendorDisputeEvidenceController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const dispute = await addVendorDisputeEvidence(
      req.user!,
      String(req.params.disputeId),
      req.body as AddDisputeEvidenceInput,
    );

    res.status(201).json({
      message: "Evidence added successfully",
      success: true,
      data: { dispute: decorateDispute(dispute) },
    });
  } catch (error) {
    next(error);
  }
};
