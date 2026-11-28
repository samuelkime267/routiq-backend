import type { NextFunction, Request, Response } from "express";
import { getCustomerCart } from "@/services/cart";

export const getCartController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const cart = await getCustomerCart(String(req.user!._id));

    res.status(200).json({
      message: "Cart retrieved successfully",
      success: true,
      data: cart,
    });
  } catch (error) {
    next(error);
  }
};
