import { z } from "zod";

export const orderIdParamSchema = z.object({
  orderId: z
    .string()
    .trim()
    .regex(/^[a-f\d]{24}$/i, "Enter a valid order id"),
});

/**
 * Full refunds only. Partial refunds are deliberately unsupported for now:
 * splitting a payment would need a per-line refund ledger that does not exist
 * yet, and every current refund reason (cancellation, rejection, dispute)
 * returns the whole order.
 */
export const refundOrderSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(5, "Explain why this order is being refunded")
    .max(500),
});

export type RefundOrderInput = z.infer<typeof refundOrderSchema>;
