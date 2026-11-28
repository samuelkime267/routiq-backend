import { Router } from "express";
import {
  getCategory,
  listCategories,
  listCategoryOptions,
  listCategoryProducts,
} from "@/controllers/marketplace";
import { optionalAuth } from "@/middleware";

const categoryRouter = Router();

// Public endpoints. `/options` and `/products` must be declared before
// `/:categoryId` so they are not captured as category ids.
categoryRouter.get("/options", listCategoryOptions);
categoryRouter.get("/", optionalAuth, listCategories);
categoryRouter.get("/:categoryId/products", optionalAuth, listCategoryProducts);
categoryRouter.get("/:categoryId", optionalAuth, getCategory);

export default categoryRouter;
