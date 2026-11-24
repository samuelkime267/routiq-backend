import type { NextFunction, Request, Response } from "express";
import type { ResolveDisputeInput } from "@/schemas/dispute";
import { decorateDispute, resolveDispute } from "@/services/disputes/query";
import { assertPermission } from "@/utils/adminAccess";

export const resolveDisputeAdmin = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const input = req.body as ResolveDisputeInput;

    // Resolving moves real money, so the operator needs both the dispute
    // permission and the permission for the chosen outcome.
    const admin = assertPermission(req.user, [
      "disputes.manage",
      input.outcome === "release" ? "escrow.release" : "refunds.manage",
    ]);

    const dispute = await resolveDispute(
      String(req.params.disputeId),
      admin,
      input,
    );

    res.status(200).json({
      message:
        dispute.outcomeError
          ? "Dispute resolved, but the escrow release needs attention"
          : "Dispute resolved successfully",
      success: true,
      data: { dispute: decorateDispute(dispute) },
    });
  } catch (error) {
    next(error);
  }
};
