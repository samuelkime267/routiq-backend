import { z } from "zod";
import {
  DISPUTE_CATEGORIES,
  DISPUTE_PRIORITIES,
  DISPUTE_RESOLUTION_OUTCOMES,
  DISPUTE_STATUSES,
} from "@/models/dispute.model";

const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined)
  .refine(
    (value) => value === undefined || !Number.isNaN(new Date(value).getTime()),
    "Enter a valid date",
  );

const objectId = (label: string) =>
  z
    .string()
    .trim()
    .regex(/^[a-f\d]{24}$/i, `Enter a valid ${label}`);

export const DISPUTE_SORT_FIELDS = [
  "createdAt",
  "updatedAt",
  "priority",
  "status",
  "reference",
] as const;

export const listDisputesQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(DISPUTE_STATUSES).optional(),
  category: z.enum(DISPUTE_CATEGORIES).optional(),
  priority: z.enum(DISPUTE_PRIORITIES).optional(),
  /** Admin ObjectId, `me`, or `unassigned`. */
  assignedTo: z.string().trim().max(40).optional(),
  /** ObjectId or customer name/email search term. */
  customer: z.string().trim().max(120).optional(),
  /** ObjectId or vendor/store name search term. */
  vendor: z.string().trim().max(120).optional(),
  order: z.string().trim().max(120).optional(),
  createdFrom: optionalDate,
  createdTo: optionalDate,
  sortBy: z.enum(DISPUTE_SORT_FIELDS).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const assignDisputeSchema = z.object({
  /** Omit to assign the dispute to yourself. */
  adminId: objectId("administrator id").optional(),
  note: z.string().trim().max(1000).optional(),
});

export const updateDisputeStatusSchema = z
  .object({
    status: z.enum(DISPUTE_STATUSES),
    note: z.string().trim().max(2000).optional(),
    /** Required when moving to AWAITING_INFORMATION. */
    message: z.string().trim().max(2000).optional(),
    /** Required when moving directly to RESOLVED. */
    resolution: z.string().trim().max(2000).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.status === "AWAITING_INFORMATION" &&
      (!value.message || value.message.length < 10)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["message"],
        message: "Describe the information the customer needs to provide",
      });
    }

    if (
      value.status === "RESOLVED" &&
      (!value.resolution || value.resolution.length < 10)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["resolution"],
        message: "A resolution of at least 10 characters is required",
      });
    }
  });

export const createDisputeNoteSchema = z.object({
  body: z
    .string()
    .trim()
    .min(3, "A note needs at least 3 characters")
    .max(2000, "Notes cannot exceed 2000 characters"),
});

export const resolveDisputeSchema = z.object({
  /**
   * Required: resolving a dispute must say where the money goes. The service
   * applies the matching escrow release or full refund.
   */
  outcome: z.enum(DISPUTE_RESOLUTION_OUTCOMES, {
    message: "Choose whether the vendor is paid or the customer is refunded",
  }),
  resolution: z
    .string()
    .trim()
    .min(10, "A resolution of at least 10 characters is required")
    .max(2000, "The resolution cannot exceed 2000 characters"),
  note: z.string().trim().max(2000).optional(),
});

/**
 * Reasons a customer can pick. Internal admin categories and legacy types stay
 * out of the marketplace so customers are not asked to classify their own case
 * in support terminology.
 */
export const CUSTOMER_DISPUTE_TYPES = [
  "non_delivery",
  "damaged_item",
  "wrong_item",
  "refund",
  "other",
] as const;

export const createCustomerDisputeSchema = z.object({
  type: z.enum(CUSTOMER_DISPUTE_TYPES),
  subject: z
    .string()
    .trim()
    .min(5, "Give the dispute a short title")
    .max(160, "Keep the title under 160 characters"),
  description: z
    .string()
    .trim()
    .min(10, "Describe what went wrong")
    .max(2000, "Keep the details under 2000 characters"),
});

/**
 * Vendor-supplied proof for an open dispute. The file itself is uploaded to
 * `/uploads` with the `dispute_evidence` purpose; this payload links it to the
 * case. A waybill image or PDF is the evidence that shipping actually happened.
 */
export const addDisputeEvidenceSchema = z.object({
  label: z
    .string()
    .trim()
    .min(3, "Give the evidence a short label")
    .max(160, "Keep the label under 160 characters"),
  url: z
    .string()
    .trim()
    .max(500)
    .refine(
      (value) => /^https?:\/\//i.test(value),
      "Upload the file first so it has a valid link",
    ),
  note: z.string().trim().max(1000, "Keep the note under 1000 characters").optional(),
});

export type ListDisputesQuery = z.infer<typeof listDisputesQuerySchema>;
export type AssignDisputeInput = z.infer<typeof assignDisputeSchema>;
export type UpdateDisputeStatusInput = z.infer<
  typeof updateDisputeStatusSchema
>;
export type CreateDisputeNoteInput = z.infer<
  typeof createDisputeNoteSchema
>;
export type ResolveDisputeInput = z.infer<typeof resolveDisputeSchema>;
export type CreateCustomerDisputeInput = z.infer<
  typeof createCustomerDisputeSchema
>;
export type AddDisputeEvidenceInput = z.infer<
  typeof addDisputeEvidenceSchema
>;
