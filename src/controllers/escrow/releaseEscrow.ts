import type { NextFunction, Request, Response } from "express";
import { auditActorFromUser, requestMetadata } from "@/lib/audit";
import { escrowIdParamSchema, releaseEscrowSchema } from "@/schemas/escrow";
import { releaseEscrowByAdmin } from "@/services/escrow/release";

export const releaseEscrow = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { escrowId } = escrowIdParamSchema.parse(req.params);
    const input = releaseEscrowSchema.parse(req.body ?? {});

    const escrow = await releaseEscrowByAdmin({
      escrowId,
      actor: auditActorFromUser(req.user),
      reason: input.reason,
      force: input.force,
      request: requestMetadata(req),
    });

    res.status(200).json({
      message: "Escrow released to the vendor",
      success: true,
      data: {
        _id: String(escrow._id),
        status: escrow.status,
        amountHeld: escrow.amountHeld,
        amountReleased: escrow.amountReleased,
        releasedAt: escrow.releasedAt ?? null,
      },
    });
  } catch (error) {
    next(error);
  }
};
