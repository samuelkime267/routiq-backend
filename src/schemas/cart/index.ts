import { z } from "zod";
import {
  MAX_CART_LINES,
  MAX_CART_QUANTITY,
} from "@/models/cart.model";

/**
 * Cart contracts.
 *
 * Only product ids and quantities cross the wire. Prices, stock and store
 * eligibility are always resolved by the API so a tampered cart cannot change
 * what an order costs.
 */
export const cartLineSchema = z
  .object({
    productId: z.string().trim().regex(/^[a-f\d]{24}$/i, "Enter a valid product id"),
    quantity: z
      .number({ error: "Enter a valid quantity" })
      .int("Quantity must be a whole number")
      .min(1, "Quantity must be at least 1")
      .max(MAX_CART_QUANTITY, `Quantity cannot exceed ${MAX_CART_QUANTITY}`),
  })
  .strict();

export const cartItemsSchema = z
  .object({
    items: z
      .array(cartLineSchema)
      .max(MAX_CART_LINES, `A cart can hold at most ${MAX_CART_LINES} products`),
  })
  .strict();

export type CartLinePayload = z.infer<typeof cartLineSchema>;
export type CartItemsInput = z.infer<typeof cartItemsSchema>;
