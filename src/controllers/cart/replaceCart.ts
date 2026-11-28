import type { NextFunction, Request, Response } from "express";
import type { CartItemsInput } from "@/schemas/cart";
import { replaceCustomerCart } from "@/services/cart";

export const replaceCartController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { items } = req.body as CartItemsInput;
    const cart = await replaceCustomerCart(String(req.user!._id), items);

    res.status(200).json({
      message: "Cart saved successfully",
      success: true,
      data: cart,
    });
  } catch (error) {
    next(error);
  }
};
