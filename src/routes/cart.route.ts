import { Router } from "express";
import {
  getCartController,
  mergeCartController,
  replaceCartController,
} from "@/controllers/cart";
import { authorizeRoles, isAuthenticated } from "@/middleware";
import { cartItemsValidator } from "@/validators/cart.validator";

/**
 * Signed-in customer cart. The guest cart stays in the browser until sign-in,
 * when the frontend merges it into this durable copy.
 */
const cartRouter = Router();

cartRouter.use(isAuthenticated, authorizeRoles("user"));

cartRouter.get("/", getCartController);
cartRouter.put("/", cartItemsValidator, replaceCartController);
cartRouter.post("/merge", cartItemsValidator, mergeCartController);

export default cartRouter;
