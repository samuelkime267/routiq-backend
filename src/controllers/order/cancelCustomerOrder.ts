import type { NextFunction, Request, Response } from "express";
import {
  customerCancelOrderSchema,
  customerReceiptParamSchema,
} from "@/schemas/order";
import { cancelCustomerOrder } from "@/services/orders/customer";

/**
 * POST /api/v1/orders/customer/:orderId/cancel
 *
 * The buyer may cancel only while the order is still pending vendor acceptance.
 * A paid order is refunded automatically; the customer is always taken from the
 * access token, never from the request body.
 */
export const cancelCustomerOrderController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { orderId } = customerReceiptParamSchema.parse(req.params);
    const { reason } = customerCancelOrderSchema.parse(req.body ?? {});

    const result = await cancelCustomerOrder(
      String(req.user!._id),
      orderId,
      reason ?? null,
    );

    const message = result.alreadyCancelled
      ? "This order is already cancelled."
      : result.refund?.state === "processed"
        ? "Order cancelled and your payment was refunded."
        : result.refund?.state === "pending"
          ? "Order cancelled. Your refund is being processed."
          : "Order cancelled.";

    res.status(200).json({
      message,
      success: true,
      data: {
        orderId: String(result.order._id),
        status: result.order.status,
        paymentStatus: result.order.paymentStatus,
        cancelledAt: result.order.cancelledAt ?? null,
        alreadyCancelled: result.alreadyCancelled,
        refund: result.refund
          ? {
              state: result.refund.state,
              refundStatus: result.refund.refundStatus,
              amount: result.refund.amount,
            }
          : null,
      },
    });
  } catch (error) {
    next(error);
  }
};
