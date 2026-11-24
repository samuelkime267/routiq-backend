import type { NextFunction, Request, Response } from "express";
import {
  createCustomerDisputeSchema,
  type CreateCustomerDisputeInput,
} from "@/schemas/dispute";
import { customerReceiptParamSchema } from "@/schemas/order";
import { createCustomerDispute } from "@/services/disputes/create";

/**
 * POST /api/v1/disputes/customer/:orderId
 *
 * A customer can dispute a shipped order, or a delivered one within 48 hours.
 * The customer always comes from the access token, so the order lookup itself
 * is what proves ownership.
 */
export const createCustomerDisputeController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { orderId } = customerReceiptParamSchema.parse(req.params);
    const input = createCustomerDisputeSchema.parse(
      req.body ?? {},
    ) as CreateCustomerDisputeInput;

    const result = await createCustomerDispute(req.user!, orderId, input);

    res.status(201).json({
      message: "Dispute submitted successfully",
      success: true,
      data: {
        dispute: result.dispute,
        orderId: String(result.order._id),
        orderNumber: result.order.orderNumber,
        windowEndsAt: result.windowEndsAt,
      },
    });
  } catch (error) {
    next(error);
  }
};
