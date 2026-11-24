import { z } from "zod";
import { ORDER_STATUSES } from "@/models/order.model";

/**
 * Customer order list query.
 *
 * The customer is always taken from the access token; there is deliberately no
 * customer id parameter that could be pointed at someone else's orders.
 */
export const customerOrdersQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const customerOrderParamSchema = z.object({
  reference: z.string().trim().min(4).max(80),
});

/**
 * Sub-order id used by customer actions such as confirming receipt. The
 * customer is still taken from the token, so the id alone grants nothing.
 */
export const customerReceiptParamSchema = z.object({
  orderId: z
    .string()
    .trim()
    .regex(/^[a-f\d]{24}$/i, "Enter a valid order id"),
});

export const customerCancelOrderSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export type CustomerCancelOrderInput = z.infer<
  typeof customerCancelOrderSchema
>;

export type CustomerOrdersQuery = z.infer<typeof customerOrdersQuerySchema>;
