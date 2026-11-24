import type { NextFunction, Request, Response } from "express";
import { auditActorFromUser, requestMetadata } from "@/lib/audit";
import { orderIdParamSchema, refundOrderSchema } from "@/schemas/order";
import { initiateOrderRefund } from "@/services/payments/refunds";

export const refundOrder = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { orderId } = orderIdParamSchema.parse(req.params);
    const input = refundOrderSchema.parse(req.body ?? {});

    const outcome = await initiateOrderRefund({
      orderId,
      reason: input.reason,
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
