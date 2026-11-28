import { NextFunction, Request, Response } from "express";
import { cartItemsSchema } from "@/schemas/cart";

export const cartItemsValidator = (
  req: Request,
  _res: Response,
  next: NextFunction,
) => {
  try {
    req.body = cartItemsSchema.parse(req.body);
    next();
  } catch (error) {
    next(error);
  }
};
