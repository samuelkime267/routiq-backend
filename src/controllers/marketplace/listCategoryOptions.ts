import type { NextFunction, Request, Response } from "express";
import { PRODUCT_CATEGORIES } from "@/config/categories";
import { categoryKey } from "@/services/marketplace/visibility";

/**
 * The fixed category list vendors choose from when creating or editing a
 * product. It is public because the vendor product form loads it after the
 * portal session is established.
 */
export const listCategoryOptions = async (
  _req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    res.status(200).json({
      message: "Category options retrieved successfully",
      success: true,
      data: {
        categories: PRODUCT_CATEGORIES.map((name) => ({
          name,
          key: categoryKey(name),
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};
