import type { NextFunction, Request, Response } from "express";
import { customerReceiptParamSchema } from "@/schemas/order";
import { confirmCustomerReceipt } from "@/services/orders/customer";

export const confirmReceipt = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { orderId } = customerReceiptParamSchema.parse(req.params);
    const result = await confirmCustomerReceipt(
      String(req.user!._id),
      orderId,
    );

    res.status(200).json({
      message: result.released
        ? "Receipt confirmed and the vendor was paid."
        : "Receipt confirmed.",
      success: true,
      data: {
        orderId: String(result.order._id),
        status: result.order.status,
        deliveredAt: result.order.deliveredAt ?? null,
        released: result.released,
        releaseBlockedBy: result.releaseBlockedBy,
      },
    });
  } catch (error) {
    next(error);
  }
};
