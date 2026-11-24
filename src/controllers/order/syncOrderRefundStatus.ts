import type { NextFunction, Request, Response } from "express";
import { auditActorFromUser, requestMetadata } from "@/lib/audit";
import { orderIdParamSchema } from "@/schemas/order";
import { syncOrderRefund } from "@/services/payments/refunds";

/**
 * Re-reads a pending refund from Paystack. Used when the refund webhook has not
 * been delivered yet, so an operator can confirm the money actually moved.
 */
export const syncOrderRefundStatus = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { orderId } = orderIdParamSchema.parse(req.params);

    const outcome = await syncOrderRefund({
      orderId,
      actor: auditActorFromUser(req.user),
      request: requestMetadata(req),
    });

    res.status(200).json({
      message: outcome.message,
      success: true,
      data: {
        orderId: outcome.orderId,
        state: outcome.state,
        refundStatus: outcome.refundStatus,
        amount: outcome.amount,
      },
    });
  } catch (error) {
    next(error);
  }
};
