import type { NextFunction, Request, Response } from "express";
import type { CartItemsInput } from "@/schemas/cart";
import { mergeCustomerCart } from "@/services/cart";

export const mergeCartController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const { items } = req.body as CartItemsInput;
    const cart = await mergeCustomerCart(String(req.user!._id), items);

    res.status(200).json({
      message: "Cart merged successfully",
      success: true,
      data: cart,
    });
  } catch (error) {
    next(error);
  }
};
